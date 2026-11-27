// Layout edits a SERVER-side Copilot run makes on the user's canvas — the run as the
// single layout writer.
//
// Browser and server layout writes are blob-level last-writer-wins (app/sync/layoutSync.ts
// adopts the newer row and drops the loser's change), so while a run is building on the
// server, the canvas changes it is asked for (rename a screen, archive a widget, lock a
// workspace's screen…) must come from the server too, through the same per-user queue +
// compare-and-set as every other run write (copilotUserData.mutateLayout). The browser is
// then told only to SHOW the result, once its tab has adopted the rev returned here.
//
// Each op is ONE mutateLayout transaction mirroring the browser operation of the same name
// in useDashboards / app/widgets/dashboards/*Ops.ts — same refusals (last workspace, last
// screen, locked screens), same cascades (a screen lock locks every widget and group).
// Callers resolve names to ids first; every op searches ALL workspaces of the blob.
//
// "Archive" here removes the box and leaves the widget's records in user_docs untouched:
// a record no screen references is exactly what the Library's orphan rescue
// (useWidgetLibrary.recoverOrphans, run when the Library opens) files into the library —
// the same place the browser's removeWidget puts it — so nothing is lost and no
// library entry has to be assembled server-side.
//
// Leaf rule: only pure layout helpers are imported from the app graph.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import {
  makeRoom,
  nearestFreeRect,
  nextSlotGeometry,
  presetSlotGeometry,
  resizeScreenBounds,
  BORDER_MERGE_PX,
  type PxRect,
  type SizePreset
} from '~/utils/dashboard/layout'
import { CANVAS_ZOOM_MAX, clampCanvasZoom } from '~/utils/dashboard/zoom'
import { createCanvasElement, type CanvasElementInput } from '~/copilot/canvasElement'
import { planElementOps, type ElementsPlan } from '~/copilot/canvasElements'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import { applyElementsPlan, normalizeBoardOrigin } from '~/utils/dashboard/boardPlan'
import {
  assertEditable,
  mutateLayout,
  readUserDoc,
  writeUserDocs,
  type Dashboard,
  type LayoutBlob,
  type LayoutWorkspace,
  type LayoutWriteHooks,
  type Widget
} from './copilotUserData'

type Db = SupabaseClient<Database>

/** The canvas a server has to assume (copilotWidgetBuild's SERVER_BOUNDS): a run never
 *  sees a viewport, so placement is computed against a common laptop canvas. */
const SERVER_BOUNDS = { w: 1440, h: 860 }
/** The synthetic "Shared" workspace (COLLAB_WORKSPACE_ID) never rides the blob, but an id
 *  a model read off the browser must still never be touched. */
const COLLAB_WORKSPACE_ID = 'collab:shared'
const NAME_MAX = 80
/** setWidgetTitle's record cap. */
const WIDGET_TITLE_MAX = 120
const SIZE_PRESETS: readonly SizePreset[] = ['hero', 'wide', 'tall', 'card', 'phone']

export interface LayoutOpOptions {
  hooks?: LayoutWriteHooks
  /** Recheck the originating turn after queue waits, reads and CAS retries. */
  assertCurrent?: () => void
}

export interface LayoutOpResult {
  /** The layout rev after the op — the rev that was read when nothing changed. */
  rev: number
  /** Whether the layout row was actually written. */
  changed: boolean
  /** One short sentence for the model and the step card. */
  summary: string
}

/**
 * An op the server cannot do faithfully because its browser twin depends on browser-only
 * state (closing a screen saves a capture of it to the screen library first). The
 * caller should hand it to the user's open tab instead of failing the request.
 */
export class LayoutOpNeedsBrowserError extends Error {
  readonly code = 'needs_browser'
}

// ───────────────────────────── locating ──────────────────────────────────

interface ScreenAt {
  ws: LayoutWorkspace
  index: number
  screen: Dashboard
}

interface WidgetAt extends ScreenAt {
  widget: Widget
}

function findScreen(layout: LayoutBlob, screenId: string): ScreenAt {
  for (const ws of layout.workspaces) {
    const index = ws.dashboards.findIndex((d) => d.id === screenId)
    if (index >= 0) {
      const screen = ws.dashboards[index]!
      if (!Array.isArray(screen.widgets)) screen.widgets = []
      return { ws, index, screen }
    }
  }
  throw new Error('That screen no longer exists — list the screens again.')
}

function findWidget(layout: LayoutBlob, widgetId: string): WidgetAt {
  for (const ws of layout.workspaces) {
    for (let index = 0; index < ws.dashboards.length; index++) {
      const screen = ws.dashboards[index]!
      const widget = (screen.widgets ?? []).find((w) => w.id === widgetId)
      if (widget) return { ws, index, screen, widget }
    }
  }
  throw new Error('That widget is on no screen any more — list the widgets again.')
}

function findWorkspace(layout: LayoutBlob, workspaceId: string): LayoutWorkspace {
  if (workspaceId === COLLAB_WORKSPACE_ID) {
    throw new Error('The Shared workspace holds screens other people share with you — it cannot be edited.')
  }
  const ws = layout.workspaces.find((w) => w.id === workspaceId)
  if (!ws) throw new Error('That workspace no longer exists — list the workspaces again.')
  if (!Array.isArray(ws.dashboards)) ws.dashboards = []
  return ws
}

function assertUnlocked(screen: Dashboard, doing: string): void {
  if (screen.locked) throw new Error(`Screen "${screen.name}" is locked — unlock it before you ${doing}.`)
}

function assertFree(widget: Widget, doing: string): void {
  if (widget.groupId) throw new Error(`"${widget.title}" is inside a group — ungroup it in the app before you ${doing}.`)
}

function cleanName(raw: string, max = NAME_MAX): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** A workspace rail letter override: 1–2 characters (graphemes, not UTF-16 units). */
function cleanIcon(raw: string): string | undefined {
  const chars = Array.from(String(raw ?? '').trim())
  return chars.length ? chars.slice(0, 2).join('') : undefined
}

function occupancy(d: Dashboard) {
  return [
    ...d.widgets.filter((w) => !w.groupId).map((w) => ({ fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
    ...(d.groups ?? []).map((g) => ({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
  ]
}

/** Run one transaction whose closure records its outcome; `null` from `edit` = no-op. */
async function transact<T>(
  db: Db,
  userId: string,
  edit: (layout: LayoutBlob) => T | null,
  opts?: LayoutOpOptions
): Promise<{ rev: number, changed: boolean, value: T | null }> {
  // A holder, not a `let`: TS does not see a closure's assignment and would narrow a
  // plain variable to its initial null.
  const box: { value: T | null } = { value: null }
  const { rev, wrote } = await mutateLayout(db, userId, (layout) => {
    opts?.assertCurrent?.()
    box.value = edit(layout)
    return box.value !== null
  }, opts?.hooks)
  return { rev, changed: wrote, value: box.value }
}

// ───────────────────────────── workspaces ────────────────────────────────

/** A new workspace with one empty screen, at the end of the rail. Activity is a view
 *  concern: the caller switches the user's tab to it if it wants to. */
export async function createLayoutWorkspace(
  db: Db,
  userId: string,
  input: { name?: string, icon?: string } = {},
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { workspaceId: string, screenId: string, name: string }> {
  const workspaceId = crypto.randomUUID()
  const screenId = crypto.randomUUID()
  const out = await transact(db, userId, (layout) => {
    const name = cleanName(input.name ?? '') || `Workspace ${layout.workspaces.length + 1}`
    const icon = input.icon !== undefined ? cleanIcon(input.icon) : undefined
    const ws: LayoutWorkspace = {
      id: workspaceId,
      name,
      ...(icon ? { icon } : {}),
      dashboards: [{ id: screenId, name: 'Screen 1', widgets: [] }]
    }
    layout.workspaces = [...layout.workspaces.filter((w) => w.id !== workspaceId), ws]
    return { name }
  }, opts)
  const name = out.value?.name ?? ''
  return { rev: out.rev, changed: out.changed, workspaceId, screenId, name, summary: `Created the workspace "${name}" with one empty screen.` }
}

/** Rename a workspace and/or set its rail letter. A blank name keeps the old one;
 *  `icon: null` clears the override back to the auto-derived initial. */
export async function renameLayoutWorkspace(
  db: Db,
  userId: string,
  workspaceId: string,
  patch: { name?: string, icon?: string | null },
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string }> {
  let name = ''
  const out = await transact(db, userId, (layout) => {
    const ws = findWorkspace(layout, workspaceId)
    const nextName = cleanName(patch.name ?? '') || ws.name
    const nextIcon = patch.icon === undefined ? ws.icon : patch.icon === null ? undefined : cleanIcon(patch.icon)
    name = nextName
    if (nextName === ws.name && nextIcon === ws.icon) return null
    ws.name = nextName
    if (nextIcon) ws.icon = nextIcon
    else delete ws.icon
    return true
  }, opts)
  return { rev: out.rev, changed: out.changed, name, summary: out.changed ? `Renamed the workspace to "${name}".` : `The workspace is already called "${name}".` }
}

/** Delete a workspace and every screen in it. The widgets' records stay (the Library's
 *  orphan rescue files them); the last workspace and one holding a live shared screen
 *  are refused. */
export async function deleteLayoutWorkspace(
  db: Db,
  userId: string,
  workspaceId: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string, screenCount: number, widgetCount: number }> {
  let info = { name: '', screenCount: 0, widgetCount: 0 }
  const out = await transact(db, userId, (layout) => {
    const ws = findWorkspace(layout, workspaceId)
    if (layout.workspaces.length <= 1) throw new Error(`"${ws.name}" is the only workspace — there has to be at least one.`)
    const live = ws.dashboards.find((d) => d.collabId)
    if (live) throw new Error(`"${ws.name}" holds the live shared screen "${live.name}" — end that session in the app first.`)
    info = {
      name: ws.name,
      screenCount: ws.dashboards.length,
      widgetCount: ws.dashboards.reduce((n, d) => n + (d.widgets?.length ?? 0), 0)
    }
    layout.workspaces = layout.workspaces.filter((w) => w.id !== workspaceId)
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    ...info,
    summary: `Deleted the workspace "${info.name}" (${info.screenCount} screen${info.screenCount === 1 ? '' : 's'}${info.widgetCount ? `; its ${info.widgetCount} widget${info.widgetCount === 1 ? '' : 's'} will be filed in the Library` : ''}).`
  }
}

// ───────────────────────────── screens ───────────────────────────────────

export async function renameLayoutScreen(
  db: Db,
  userId: string,
  screenId: string,
  name: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string }> {
  let next = ''
  const out = await transact(db, userId, (layout) => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    next = cleanName(name) || screen.name
    if (next === screen.name) return null
    screen.name = next
    return true
  }, opts)
  return { rev: out.rev, changed: out.changed, name: next, summary: out.changed ? `Renamed the screen to "${next}".` : `The screen is already called "${next}".` }
}

/**
 * Closing a screen in the app first saves a CAPTURE of it (code of every widget, the
 * whiteboard) to the screen library, then removes it — and that capture is assembled
 * from browser state. A server-side close would drop the screen without its library
 * entry, so this always asks for the browser (see LayoutOpNeedsBrowserError).
 */
export async function closeLayoutScreen(_db: Db, _userId: string, _screenId: string, _opts?: LayoutOpOptions): Promise<never> {
  throw new LayoutOpNeedsBrowserError('Closing a screen saves it to the Library first, which needs the open app — close it from the app.')
}

/** No screen duplication exists in the app either: a copy needs fresh widget RECORDS
 *  (code, versions, state), not just new boxes. Refused rather than half-done. */
export async function duplicateLayoutScreen(_db: Db, _userId: string, _screenId: string, _opts?: LayoutOpOptions): Promise<never> {
  throw new Error('Duplicating a screen is not supported yet — create a new screen and add the widgets you want instead.')
}

/** Move a screen to the end of another workspace. A workspace keeps at least one screen. */
export async function moveLayoutScreen(
  db: Db,
  userId: string,
  screenId: string,
  workspaceId: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { screenName: string, workspaceName: string }> {
  let names = { screenName: '', workspaceName: '' }
  const out = await transact(db, userId, (layout) => {
    const from = findScreen(layout, screenId)
    assertEditable(from.screen)
    const target = findWorkspace(layout, workspaceId)
    names = { screenName: from.screen.name, workspaceName: target.name }
    if (target.id === from.ws.id) return null
    if (from.ws.dashboards.length <= 1) {
      throw new Error(`"${from.screen.name}" is the only screen in "${from.ws.name}" — a workspace needs at least one.`)
    }
    from.ws.dashboards = from.ws.dashboards.filter((d) => d.id !== screenId)
    target.dashboards = [...target.dashboards, from.screen]
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    ...names,
    summary: out.changed
      ? `Moved the screen "${names.screenName}" to the workspace "${names.workspaceName}".`
      : `"${names.screenName}" is already in "${names.workspaceName}".`
  }
}

/** Lock or unlock a screen. Like the app's toggleLock, the lock cascades: every widget
 *  and group follows the screen, so the per-widget state always mirrors it. */
export async function setLayoutScreenLock(
  db: Db,
  userId: string,
  screenId: string,
  locked: boolean,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string, locked: boolean }> {
  let name = ''
  const out = await transact(db, userId, (layout) => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    name = screen.name
    const already = !!screen.locked === locked
      && screen.widgets.every((w) => !!w.locked === locked)
      && (screen.groups ?? []).every((g) => !!g.locked === locked)
    if (already) return null
    screen.locked = locked
    for (const w of screen.widgets) w.locked = locked
    for (const g of screen.groups ?? []) g.locked = locked
    return true
  }, opts)
  const verb = locked ? 'Locked' : 'Unlocked'
  return {
    rev: out.rev,
    changed: out.changed,
    name,
    locked,
    summary: out.changed ? `${verb} the screen "${name}".` : `The screen "${name}" is already ${locked ? 'locked' : 'unlocked'}.`
  }
}

/** Remove every widget and group from a screen (whiteboard elements stay, as in the
 *  app). The widgets' records are left for the Library's orphan rescue. */
export async function clearLayoutScreen(
  db: Db,
  userId: string,
  screenId: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string, removed: number }> {
  let info = { name: '', removed: 0 }
  const out = await transact(db, userId, (layout) => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    assertUnlocked(screen, 'clear it')
    info = { name: screen.name, removed: screen.widgets.length }
    if (!screen.widgets.length && !(screen.groups ?? []).length) return null
    screen.widgets = []
    screen.groups = []
    delete screen.mobileOrder
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    ...info,
    summary: out.changed
      ? `Cleared the screen "${info.name}" (${info.removed} widget${info.removed === 1 ? '' : 's'} will be filed in the Library).`
      : `The screen "${info.name}" is already empty.`
  }
}

/** How big a screen's canvas is drawn. A fraction (0.3–2) or a percentage (30–200);
 *  snapped to 10% steps like the app. A locked screen still zooms — looking is not editing. */
export async function setLayoutScreenZoom(
  db: Db,
  userId: string,
  screenId: string,
  zoom: number,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { name: string, zoom: number }> {
  const z = clampCanvasZoom(Number.isFinite(zoom) && zoom > CANVAS_ZOOM_MAX ? zoom / 100 : zoom)
  let name = ''
  const out = await transact(db, userId, (layout) => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    name = screen.name
    if (clampCanvasZoom(screen.zoom) === z) return null
    screen.zoom = z
    return true
  }, opts)
  return { rev: out.rev, changed: out.changed, name, zoom: z, summary: `The screen "${name}" is drawn at ${Math.round(z * 100)}%.` }
}

/** Same explicit axis states as the canvas menu; like its toggles this is allowed
 *  on a locked screen and changes no widget geometry. */
export async function setLayoutScreenScroll(
  db: Db, userId: string, screenId: string, axes: { x?: boolean, y?: boolean }, opts?: LayoutOpOptions
): Promise<LayoutOpResult> {
  let name = ''
  const out = await transact(db, userId, layout => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    name = screen.name
    let changed = false
    for (const [axis, field] of [['x', 'allowXScroll'], ['y', 'allowYScroll']] as const) {
      const next = axes[axis]
      if (next === undefined || (screen[field] !== false) === next) continue
      screen[field] = next
      changed = true
    }
    return changed ? true : null
  }, opts)
  return { rev: out.rev, changed: out.changed, summary: `Set scrolling on "${name}": ${[axes.x !== undefined ? `horizontal ${axes.x ? 'on' : 'off'}` : '', axes.y !== undefined ? `vertical ${axes.y ? 'on' : 'off'}` : ''].filter(Boolean).join(', ')}.` }
}

/** One layout transaction, with the same board factory and defaults as manual
 *  insertion. The server is the sole writer during a platform run. */
export async function insertLayoutCanvasElement(
  db: Db, userId: string, screenId: string, input: CanvasElementInput, opts?: LayoutOpOptions
): Promise<LayoutOpResult & { element: BoardElement }> {
  const id = crypto.randomUUID()
  const out = await transact(db, userId, layout => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    assertUnlocked(screen, 'insert an element')
    const above = input.above ?? (screen.widgets.some(w => !w.hidden && !w.groupId) || !!screen.groups?.length)
    const element = createCanvasElement({ ...input, above }, id, SERVER_BOUNDS, typeof screen.zoom === 'number' ? screen.zoom : 1)
    ;(screen.boardElements ??= []).push(element)
    return { element, name: screen.name }
  }, opts)
  const element = out.value!.element
  return { rev: out.rev, changed: out.changed, element, summary: `Inserted ${element.kind} [${id}] on "${out.value!.name}".` }
}

/**
 * `canvas_elements` on the server: plan the batch against the screen as it is in the
 * blob and write it in the SAME transaction, so the boxes a connector was routed against
 * are the boxes it lands next to. Mirrors useDashboards.applyBoardPlan (same planner,
 * same apply), minus the undo step a server write has no stack for.
 */
export async function applyLayoutBoardOps(
  db: Db, userId: string, screenId: string, ops: unknown, opts?: LayoutOpOptions
): Promise<LayoutOpResult & { plan: ElementsPlan, ids: string[], updated: number, removed: number, elements: BoardElement[] }> {
  // A holder: a focus- or list-only batch reads without writing (the edit returns null).
  const held: { plan?: ElementsPlan, ids: string[], updated: number, removed: number, elements: BoardElement[], name: string } =
    { ids: [], updated: 0, removed: 0, elements: [], name: '' }
  const out = await transact(db, userId, (layout) => {
    const { screen } = findScreen(layout, screenId)
    assertEditable(screen)
    const list = screen.boardElements ?? []
    const others = [
      ...screen.widgets.filter((w) => !w.groupId && !w.hidden).map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
      ...(screen.groups ?? []).map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
    ]
    const plan = planElementOps(ops, list, SERVER_BOUNDS, others)
    Object.assign(held, { plan, elements: list, name: screen.name, ids: [], updated: 0, removed: 0 })
    if (!plan.adds.length && !plan.updates.length && !plan.removes.length) return null
    assertUnlocked(screen, 'draw on its board')
    const done = applyElementsPlan((screen.boardElements ??= list), plan, () => crypto.randomUUID())
    normalizeBoardOrigin(screen)
    Object.assign(held, done, { elements: screen.boardElements })
    return true
  }, opts)
  const parts = [held.ids.length ? `added ${held.ids.length}` : '', held.updated ? `updated ${held.updated}` : '', held.removed ? `removed ${held.removed}` : ''].filter(Boolean)
  return {
    rev: out.rev,
    changed: out.changed,
    plan: held.plan!,
    ids: held.ids,
    updated: held.updated,
    removed: held.removed,
    elements: held.elements,
    summary: parts.length ? `Board on "${held.name}": ${parts.join(', ')}.` : 'Nothing changed.'
  }
}

// ───────────────────────────── widgets ───────────────────────────────────

/**
 * Rename a widget box. The app also files the name on the widget's RECORD
 * (meta.title — what the phone, a share and a publish read); that is done here too,
 * best-effort and after the layout write, never for a "Widget N" placeholder.
 */
export async function renameLayoutWidget(
  db: Db,
  userId: string,
  widgetId: string,
  title: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { title: string, recordTitled: boolean }> {
  const next = cleanName(title, WIDGET_TITLE_MAX)
  if (!next) throw new Error('A widget needs a non-empty title.')
  const out = await transact(db, userId, (layout) => {
    const { screen, widget } = findWidget(layout, widgetId)
    assertEditable(screen)
    assertUnlocked(screen, 'rename its widgets')
    if (widget.title === next) return null
    widget.title = next
    return true
  }, opts)
  let recordTitled = false
  if (!/^Widget \d+$/.test(next)) {
    try {
      recordTitled = await fileRecordTitle(db, userId, widgetId, next)
    } catch {
      /* cosmetic — the box keeps its label */
    }
  }
  return { rev: out.rev, changed: out.changed, title: next, recordTitled, summary: out.changed ? `Renamed the widget to "${next}".` : `The widget is already called "${next}".` }
}

/** The cloud driver's setWidgetTitle for a server: titledMeta on the head doc. */
async function fileRecordTitle(db: Db, userId: string, widgetId: string, title: string): Promise<boolean> {
  const head = await readUserDoc<{ meta?: Record<string, unknown> } & Record<string, unknown>>(db, userId, 'widget', widgetId)
  if (!head || (head.meta?.title ?? '') === title) return false
  const meta = {
    ...head.meta,
    description: (head.meta?.description as string | undefined) ?? '',
    category: (head.meta?.category as string | undefined) ?? '',
    tags: (head.meta?.tags as string[] | undefined) ?? [],
    title
  }
  await writeUserDocs(db, userId, [{ collection: 'widget', docId: widgetId, data: { ...head, meta } }])
  return true
}

/** Take a widget off its screen. Its records stay in place for the Library's orphan
 *  rescue, which files it in the library like the app's close does. */
export async function archiveLayoutWidget(
  db: Db,
  userId: string,
  widgetId: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { screenId: string, title: string }> {
  let info = { screenId: '', title: '' }
  const out = await transact(db, userId, (layout) => {
    const { screen, widget } = findWidget(layout, widgetId)
    assertEditable(screen)
    assertUnlocked(screen, 'close its widgets')
    assertFree(widget, 'close it')
    info = { screenId: screen.id, title: widget.title }
    screen.widgets = screen.widgets.filter((w) => w.id !== widgetId)
    if (Array.isArray(screen.mobileOrder)) screen.mobileOrder = (screen.mobileOrder as string[]).filter((id) => id !== widgetId)
    return true
  }, opts)
  return { rev: out.rev, changed: out.changed, ...info, summary: `Closed "${info.title}" — it will be filed in the Library.` }
}

/** Move a free widget to another screen (any workspace), into the next free slot there. */
export async function moveLayoutWidget(
  db: Db,
  userId: string,
  widgetId: string,
  screenId: string,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { title: string, screenName: string, workspaceName: string }> {
  let info = { title: '', screenName: '', workspaceName: '' }
  const out = await transact(db, userId, (layout) => {
    const from = findWidget(layout, widgetId)
    const to = findScreen(layout, screenId)
    info = { title: from.widget.title, screenName: to.screen.name, workspaceName: to.ws.name }
    if (from.screen.id === to.screen.id) return null
    assertEditable(from.screen)
    assertEditable(to.screen)
    assertUnlocked(from.screen, 'move its widgets')
    assertUnlocked(to.screen, 'move widgets onto it')
    assertFree(from.widget, 'move it')
    const w = from.widget
    from.screen.widgets = from.screen.widgets.filter((x) => x.id !== widgetId)
    // The phone stack order is a list of ids — a departed widget must not keep its slot.
    if (Array.isArray(from.screen.mobileOrder)) {
      from.screen.mobileOrder = (from.screen.mobileOrder as string[]).filter((id) => id !== widgetId)
    }
    Object.assign(w, nextSlotGeometry(occupancy(to.screen), SERVER_BOUNDS))
    to.screen.widgets = [...to.screen.widgets, w]
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    ...info,
    summary: out.changed
      ? `Moved "${info.title}" to the screen "${info.screenName}"${info.workspaceName ? ` in "${info.workspaceName}"` : ''}.`
      : `"${info.title}" is already on "${info.screenName}".`
  }
}

/**
 * Give a free widget a content-shaped size (hero / wide / tall / card / phone), keeping
 * its top-left corner, then shove whatever it now overlaps out of the way — the app's
 * reshape + makeRoom, against the server's nominal canvas. Like any resize in the app,
 * this marks the screen as arranged by hand.
 */
export async function resizeLayoutWidget(
  db: Db,
  userId: string,
  widgetId: string,
  preset: SizePreset,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { title: string, preset: SizePreset }> {
  if (!SIZE_PRESETS.includes(preset)) throw new Error(`Unknown size "${preset}" — use one of ${SIZE_PRESETS.join(', ')}.`)
  let title = ''
  const out = await transact(db, userId, (layout) => {
    const { screen, widget } = findWidget(layout, widgetId)
    assertEditable(screen)
    assertUnlocked(screen, 'resize its widgets')
    assertFree(widget, 'resize it')
    if (widget.locked) throw new Error(`"${widget.title}" is locked — unlock it first.`)
    title = widget.title
    // The preset's ideal size on an empty canvas = its fractions (shaped for `phone`).
    const { fw, fh } = presetSlotGeometry([], SERVER_BOUNDS, preset)
    // Same rule as the app's reshape: the box slides back onto the canvas unless that
    // axis was explicitly opened up for scrolling.
    const fx = Math.max(0, screen.allowXScroll === true ? widget.fx : Math.min(widget.fx, 1 - fw))
    const fy = Math.max(0, screen.allowYScroll === true ? widget.fy : Math.min(widget.fy, 1 - fh))
    const same = [fx - widget.fx, fy - widget.fy, fw - widget.fw, fh - widget.fh].every((d) => Math.abs(d) < 1e-4)
    if (same) return null
    Object.assign(widget, { fx, fy, fw, fh })
    screen.handArranged = true
    shoveAround(screen, widgetId)
    return true
  }, opts)
  return { rev: out.rev, changed: out.changed, title, preset, summary: out.changed ? `Resized "${title}" to ${preset}.` : `"${title}" is already that size.` }
}

/** layoutOps.makeRoomFor for a server: everything the box overlaps takes its shortest way out. */
function shoveAround(screen: Dashboard, boxId: string): void {
  const b = SERVER_BOUNDS
  // An axis scrolls unless the screen turned it off (canvasScrollEnabled).
  const bounds = resizeScreenBounds(b, { allowX: screen.allowXScroll !== false, allowY: screen.allowYScroll !== false })
  const free = screen.widgets.filter((w) => !w.groupId && !w.floating)
  const groups = screen.groups ?? []
  const rects: PxRect[] = [
    ...free.map((w) => ({ id: w.id, x: w.fx * b.w, y: w.fy * b.h, w: w.fw * b.w, h: w.fh * b.h })),
    ...groups.map((g) => ({ id: g.id, x: g.fx * b.w, y: g.fy * b.h, w: g.fw * b.w, h: g.fh * b.h }))
  ]
  const immovable = [...free.filter((w) => w.locked).map((w) => w.id), ...groups.filter((g) => g.locked).map((g) => g.id)]
  let result = makeRoom(rects, boxId, bounds, { merge: BORDER_MERGE_PX, immovable })
  if (!result) {
    const slid = nearestFreeRect(rects, boxId, bounds, { merge: BORDER_MERGE_PX })
    if (!slid) return
    result = new Map([[boxId, slid]])
  }
  for (const [id, r] of result) {
    const target = free.find((w) => w.id === id) ?? groups.find((g) => g.id === id)
    if (!target) continue
    target.fx = r.x / b.w
    target.fy = r.y / b.h
  }
}

/** Lock or unlock one widget. While its screen is locked the screen lock owns every
 *  widget, so this is refused (the app's toggleWidgetLock is a no-op there). */
export async function setLayoutWidgetLock(
  db: Db,
  userId: string,
  widgetId: string,
  locked: boolean,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { title: string, locked: boolean }> {
  let title = ''
  const out = await transact(db, userId, (layout) => {
    const { screen, widget } = findWidget(layout, widgetId)
    assertEditable(screen)
    title = widget.title
    if (screen.locked) throw new Error(`Screen "${screen.name}" is locked, which locks all its widgets — unlock the screen instead.`)
    if (!!widget.locked === locked) return null
    widget.locked = locked
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    title,
    locked,
    summary: out.changed ? `${locked ? 'Locked' : 'Unlocked'} "${title}".` : `"${title}" is already ${locked ? 'locked' : 'unlocked'}.`
  }
}

/** Hide or show a widget. Display-only (geometry untouched), so allowed on a locked screen. */
export async function setLayoutWidgetHidden(
  db: Db,
  userId: string,
  widgetId: string,
  hidden: boolean,
  opts?: LayoutOpOptions
): Promise<LayoutOpResult & { title: string, hidden: boolean }> {
  let title = ''
  const out = await transact(db, userId, (layout) => {
    const { screen, widget } = findWidget(layout, widgetId)
    assertEditable(screen)
    title = widget.title
    if (!!widget.hidden === hidden) return null
    widget.hidden = hidden
    return true
  }, opts)
  return {
    rev: out.rev,
    changed: out.changed,
    title,
    hidden,
    summary: out.changed ? `${hidden ? 'Hid' : 'Showed'} "${title}".` : `"${title}" is already ${hidden ? 'hidden' : 'visible'}.`
  }
}
