// Turning a published payload back into live canvas objects.
//
// The inverse of capture.ts. Every `ref` in the payload is remapped to a FRESH local
// id, so installing the same screen twice yields two independent copies (and a
// payload's refs can never collide with ids already on the device). Groups and links
// are re-pointed through the same map; anything pointing at a ref the payload doesn't
// define is dropped rather than installed broken.
//
// Pure: it returns what to write, the caller performs the I/O (useAssetInstall).

import type { Dashboard, Group, Widget } from '~/composables/widgets/useDashboards'
import type { ScreenPayload } from '~/marketplace/assetTypes'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetFile } from '~/widgets/files'
import { reidBoardElements } from '~/utils/dashboard/boardElement'

/** A widget record to create alongside the screen (code lives in IndexedDB). */
export interface PendingWidgetRecord {
  widgetId: string
  title: string
  code: string
  /** The published tree, when the widget has one (see AssetWidget.files). */
  files?: WidgetFile[]
  /** The published widget's identity and commit record, carried onto the copy so an
   *  installed widget keeps its authors and its traceable id (see ~/widgets/lineage). */
  lineage?: WidgetLineage
  history?: PublicCommit[]
}

/** A link to recreate between two freshly-installed widgets. */
export interface PendingLink {
  sourceWidgetId: string
  targetWidgetId: string
  title: string
  code: string
  enabled: boolean
  bidirectional: boolean
}

export interface ScreenBuild {
  dashboard: Dashboard
  records: PendingWidgetRecord[]
  links: PendingLink[]
}

/**
 * Build one screen from a payload. `newId` is injected so tests get deterministic
 * ids and the app gets crypto.randomUUID. `name` overrides the payload's title
 * (used when a workspace install has to disambiguate screen names).
 */
export function buildScreen(
  payload: ScreenPayload,
  newId: () => string,
  name?: string
): ScreenBuild {
  const idByRef = new Map<string, string>()
  const refOf = (ref: string): string => {
    let id = idByRef.get(ref)
    if (!id) {
      id = newId()
      idByRef.set(ref, id)
    }
    return id
  }

  // Groups first: a member widget needs its group's new id while being built.
  const groups: Group[] = []
  const groupRefs = new Set<string>()
  for (const g of payload.groups) {
    if (!g.memberRefs.length) continue
    groupRefs.add(g.ref)
    groups.push({
      id: refOf(g.ref),
      fx: g.fx,
      fy: g.fy,
      fw: g.fw,
      fh: g.fh,
      title: g.title,
      layout: g.layout,
      memberIds: [],
      ...(g.locked ? { locked: true } : {}),
      ...(g.headerHidden ? { headerHidden: true } : {})
    })
  }

  const widgets: Widget[] = []
  const records: PendingWidgetRecord[] = []
  const installedRefs = new Set<string>()
  for (const w of payload.widgets) {
    if (!w.code.trim()) continue
    const id = refOf(w.ref)
    installedRefs.add(w.ref)
    const inGroup = !!w.groupRef && groupRefs.has(w.groupRef)
    widgets.push({
      id,
      title: w.title,
      fx: w.fx,
      fy: w.fy,
      fw: w.fw,
      fh: w.fh,
      ...(inGroup ? { groupId: refOf(w.groupRef!) } : {}),
      ...(w.locked ? { locked: true } : {}),
      ...(w.headerHidden ? { headerHidden: true } : {}),
      ...(w.hidden ? { hidden: true } : {}),
      ...(typeof w.contentZoom === 'number' ? { contentZoom: w.contentZoom } : {})
    })
    records.push({
      widgetId: id,
      title: w.title,
      code: w.code,
      ...(w.files?.length ? { files: w.files } : {}),
      ...(w.lineage ? { lineage: w.lineage } : {}),
      ...(w.history?.length ? { history: w.history } : {})
    })
  }

  // Membership in payload order, skipping members whose widget didn't install.
  for (const g of payload.groups) {
    const group = groups.find((x) => x.id === idByRef.get(g.ref))
    if (!group) continue
    group.memberIds = g.memberRefs.filter((ref) => installedRefs.has(ref)).map((ref) => refOf(ref))
    const active = g.activeMemberRef && installedRefs.has(g.activeMemberRef)
      ? refOf(g.activeMemberRef)
      : group.memberIds[0]
    if (active) group.activeWidgetId = active
  }

  // A group emptied by the filter releases its (now free) members back to the canvas.
  const surviving = groups.filter((g) => g.memberIds.length > 0)
  const survivingIds = new Set(surviving.map((g) => g.id))
  for (const w of widgets) {
    if (w.groupId && !survivingIds.has(w.groupId)) delete w.groupId
  }

  const links: PendingLink[] = []
  for (const l of payload.links) {
    if (!installedRefs.has(l.sourceRef) || !installedRefs.has(l.targetRef)) continue
    if (!l.code.trim()) continue
    links.push({
      sourceWidgetId: refOf(l.sourceRef),
      targetWidgetId: refOf(l.targetRef),
      title: l.title,
      code: l.code,
      enabled: l.enabled !== false,
      bidirectional: !!l.bidirectional
    })
  }

  // Whiteboard annotations: pure data, just remap to fresh local ids.
  // Fresh ids; connectors rebound to the new ids of what they join.
  const boardElements = reidBoardElements(payload.boardElements ?? [], newId, (ref) => idByRef.get(ref))

  const dashboard: Dashboard = {
    id: newId(),
    name: (name ?? payload.title ?? '').trim() || 'Screen',
    widgets,
    ...(surviving.length ? { groups: surviving } : {}),
    ...(boardElements.length ? { boardElements } : {}),
    ...(payload.allowXScroll ? { allowXScroll: true } : {}),
    ...(payload.allowYScroll ? { allowYScroll: true } : {})
  }

  return { dashboard, records, links }
}

/** Build every screen of a workspace payload in one pass. */
export function buildScreens(
  screens: ScreenPayload[],
  newId: () => string
): ScreenBuild[] {
  return screens.map((s) => buildScreen(s, newId)).filter((b) => b.dashboard.widgets.length > 0)
}

/**
 * A name that doesn't collide with `taken`, by appending " (2)", " (3)", … —
 * installing the same screen twice should read as two copies, not one ambiguous
 * pair. Comparison is trimmed + case-insensitive, like the rename affordances.
 */
export function uniqueName(desired: string, taken: readonly string[]): string {
  const base = desired.trim() || 'Screen'
  const used = new Set(taken.map((n) => n.trim().toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} (${n})`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
  return base
}
