// The account's replicated state, as a server-side Copilot run sees it.
//
// A run executes with no browser: what the user "has" is what the cloud rows say —
// screens and widget boxes in the account's workspace_layouts row (see the section
// below), and connections, wires, widget state and settings in user_docs (see
// app/sync/docTypes.ts for the collections). This module is the read/write adapter
// over those rows for the server tool executor. Every write carries a server origin
// so each device treats it as a foreign change and pulls it, and a screen edit
// replaces only that screen inside the layout, under compare-and-set, so a concurrent
// client edit of another screen is never touched.
//
// Credentials never live in user_docs; a connection's secrets are decrypted here
// from the vault (user_secrets) for one call only — the ownerConnection.ts rule.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { decryptSecret } from './secretBox'
import type { OpenedConnection } from './widgetApps/ownerConnections'

// STRUCTURAL leaf copies of the client's Widget / Dashboard / WorkspaceTreeDoc / Link
// shapes (useDashboards.ts, sync/shred.ts, widgets/db/linkDb.ts). Deliberately NOT
// `import type`d from those modules: even a type-only edge pulls the whole browser
// graph (window, localStorage, IndexedDB) into Nitro's DOM-less program and fails the
// typecheck — the "leaf modules, not import edges" rule. Only the fields the server
// reads or writes are named; everything else rides along untouched via the spread.

export interface Widget {
  id: string
  fx: number
  fy: number
  fw: number
  fh: number
  title: string
  locked?: boolean
  hidden?: boolean
  tiled?: boolean
  groupId?: string
  [k: string]: unknown
}

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
  groups?: { id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean, [k: string]: unknown }[]
  boardElements?: { id: string, fx: number, fy: number, fw: number, fh: number, locked?: boolean, [k: string]: unknown }[]
  locked?: boolean
  handArranged?: boolean
  [k: string]: unknown
}

export interface WorkspaceTreeDoc {
  schemaVersion?: number
  workspaces: { id: string, name: string, icon?: string, dashboardIds: string[] }[]
}

export interface Link {
  id: string
  sourceWidgetId: string
  targetWidgetId: string
  title: string
  enabled: boolean
  bidirectional: boolean
  versions: { id: string, code: string, [k: string]: unknown }[]
  activeVersionId: string | null
}

type Db = SupabaseClient<Database>

export const COPILOT_RUN_ORIGIN = 'server:copilot-run'

/** The replicated 'connection' doc (app/connections/connectionDb.ts): the Connection
 *  minus its credentials, plus whether the vault holds any. */
export interface ConnectionMetaDoc {
  id: string
  venueId: string
  label: string
  environment?: string
  scope?: string
  hasCredentials: boolean
  accounts?: { id: string, label?: string }[]
  defaultAccountId?: string
  status?: string
}

export async function readUserDoc<T>(db: Db, userId: string, collection: string, docId: string): Promise<T | null> {
  const { data, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', collection)
    .eq('doc_id', docId)
    .maybeSingle()
  if (error) throw new Error(`${collection} read failed: ${error.message}`)
  if (!data || data.deleted) return null
  return data.data as T
}

export async function listUserDocs<T>(db: Db, userId: string, collection: string): Promise<{ docId: string, data: T }[]> {
  const { data, error } = await db
    .from('user_docs')
    .select('doc_id, data, deleted')
    .eq('user_id', userId)
    .eq('collection', collection)
  if (error) throw new Error(`${collection} list failed: ${error.message}`)
  return (data ?? []).filter((r) => !r.deleted).map((r) => ({ docId: r.doc_id, data: r.data as T }))
}

export interface UserDocWrite {
  collection: string
  docId: string
  /** null tombstones the doc. */
  data: unknown | null
}

/** Upsert docs with the server origin so every device pulls them. */
export async function writeUserDocs(db: Db, userId: string, writes: UserDocWrite[]): Promise<void> {
  if (!writes.length) return
  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: userId,
      collection: w.collection,
      doc_id: w.docId,
      data: (w.data ?? null) as Json,
      deleted: w.data == null,
      origin: COPILOT_RUN_ORIGIN
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`user_docs write failed: ${error.message}`)
}

// ───────────────────────────── workspaces / screens ──────────────────────
//
// The layout's ONE home is public.workspace_layouts (migration 0053, app/sync/layoutSync.ts):
// a single jsonb blob per account — workspaces, each with its screens and their widget
// boxes. The legacy user_docs 'workspaces'/'screen' collections stopped being written at
// that cutover, so reading them answered "no workspace yet" for every account created
// since, and a stale frozen tree for every account older than it — while the user's
// canvas was full of widgets.
//
// Writes go through the same compare-and-set on `rev` as push_workspace_layout (0062),
// done here as a conditional UPDATE because a run executes with the service role (no
// auth.uid() for the RPC). The row is stamped with the run origin, so every open tab
// sees a foreign write with a higher rev and adopts it live (layoutSync's realtime
// handler). A lost race re-reads and re-applies the edit to the fresh blob.

/** A workspace as stored in the layout blob (useDashboards' Workspace minus its
 *  local-only active pointer). */
export interface LayoutWorkspace {
  id: string
  name: string
  icon?: string
  dashboards: Dashboard[]
  [k: string]: unknown
}

export interface LayoutBlob {
  schemaVersion?: number
  workspaces: LayoutWorkspace[]
}

const LAYOUT_CAS_ATTEMPTS = 4

/**
 * Route the layout row through the signed-in user's own client, everything else
 * through `db`.
 *
 * An ATTACHED run has the user's session (the route's cookie or bearer), and that is
 * the right identity for their canvas: RLS scopes the row to its owner exactly as it
 * does for the browser, and the table's `authenticated` grant (0053) already covers it.
 * A detached run (the copilot:run sweep) has no session and falls back to the service
 * role, which needs 0164's grant. Other tables keep the service role either way — their
 * grants and the run's own bookkeeping (copilot_runs, build jobs) are written for it.
 */
export function withLayoutClient(db: Db, layoutDb: Db): Db {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'from') {
        return (table: string) => (table === 'workspace_layouts' ? layoutDb : target).from(table as never)
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

function isLayoutBlob(v: unknown): v is LayoutBlob {
  return !!v && typeof v === 'object' && Array.isArray((v as LayoutBlob).workspaces)
}

/** The account's authoritative layout and its rev, or null when it has none yet. */
export async function readLayout(db: Db, userId: string): Promise<{ layout: LayoutBlob, rev: number } | null> {
  const { data, error } = await db
    .from('workspace_layouts')
    .select('layout, rev')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`layout read failed: ${error.message}`)
  if (!data || !isLayoutBlob(data.layout)) return null
  const layout = data.layout as LayoutBlob
  for (const ws of layout.workspaces) if (!Array.isArray(ws.dashboards)) ws.dashboards = []
  return { layout, rev: Number(data.rev) || 0 }
}

/**
 * Read-modify-write the layout under compare-and-set. `mutate` edits the blob in place
 * and may run more than once (a lost race re-runs it on the fresh blob), so it must
 * derive everything from its argument. Returning false skips the write.
 */
/**
 * Layout writes of one account, serialized within this isolate. A Copilot crew runs up
 * to eight lanes in one Worker, and parallel create_widget calls each add a box to the
 * same layout row: CAS alone would make them retry against each other until
 * LAYOUT_CAS_ATTEMPTS ran out ("the layout kept changing"). Queued here they land one
 * after another; CAS still guards against other devices and other isolates.
 */
const layoutQueues = new Map<string, Promise<unknown>>()

/**
 * Observers of one layout write — how a caller learns WHICH revision it produced (a
 * browser told to switch to the result waits until its tab has adopted that rev) and
 * what the canvas looked like right before it (a run's "revert my last change").
 * Both fire only for a write that actually landed, with the attempt that won the CAS.
 */
export interface LayoutWriteHooks {
  /** The blob + rev as they were immediately BEFORE this write (a private copy). */
  onBeforeWrite?: (snapshot: { layout: LayoutBlob, rev: number }) => void
  /** The rev this write produced. */
  onWrite?: (rev: number) => void
}

export interface LayoutWriteResult {
  layout: LayoutBlob
  /** The rev after the write — or the rev that was read, when nothing was written. */
  rev: number
  /** False when `mutate` returned false (nothing to change). */
  wrote: boolean
}

export function mutateLayout(
  db: Db,
  userId: string,
  mutate: (layout: LayoutBlob) => boolean | void,
  hooks?: LayoutWriteHooks
): Promise<LayoutWriteResult> {
  const prev = layoutQueues.get(userId) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(() => mutateLayoutNow(db, userId, mutate, hooks))
  layoutQueues.set(userId, next)
  void next.finally(() => {
    if (layoutQueues.get(userId) === next) layoutQueues.delete(userId)
  }).catch(() => {})
  return next
}

async function mutateLayoutNow(
  db: Db,
  userId: string,
  mutate: (layout: LayoutBlob) => boolean | void,
  hooks?: LayoutWriteHooks
): Promise<LayoutWriteResult> {
  for (let attempt = 0; attempt < LAYOUT_CAS_ATTEMPTS; attempt++) {
    const row = await readLayout(db, userId)
    if (!row) throw new Error('This account has no workspace yet — open the app once to create one.')
    // `mutate` edits the blob in place, so the "before" copy has to be taken first.
    const before = hooks?.onBeforeWrite ? structuredClone(row.layout) : null
    if (mutate(row.layout) === false) return { layout: row.layout, rev: row.rev, wrote: false }
    const { data, error } = await db
      .from('workspace_layouts')
      .update({
        layout: row.layout as unknown as Json,
        rev: row.rev + 1,
        origin: COPILOT_RUN_ORIGIN,
        updated_at: new Date().toISOString()
      })
      .eq('user_id', userId)
      .eq('rev', row.rev)
      .select('rev')
    if (error) throw new Error(`layout write failed: ${error.message}`)
    if (data?.length) {
      const rev = Number((data[0] as { rev?: unknown }).rev) || row.rev + 1
      if (before) hooks?.onBeforeWrite?.({ layout: before, rev: row.rev })
      hooks?.onWrite?.(rev)
      return { layout: row.layout, rev, wrote: true }
    }
  }
  throw new Error('The layout kept changing on another device — try again in a moment.')
}

function screenLocation(layout: LayoutBlob, screenId: string): { ws: LayoutWorkspace, index: number } | null {
  for (const ws of layout.workspaces) {
    const index = ws.dashboards.findIndex((d) => d.id === screenId)
    if (index >= 0) return { ws, index }
  }
  return null
}

/** A live-collaboration screen keeps its geometry in screen_collab_layout; the blob
 *  only holds an empty pointer to it, so editing it here would edit nothing real. */
export function assertEditable(screen: Dashboard): void {
  if (screen.collabId) {
    throw new Error(`Screen "${screen.name}" is a live shared session — edit it in the app, not from a background run.`)
  }
}

function treeOf(layout: LayoutBlob): WorkspaceTreeDoc {
  return {
    schemaVersion: layout.schemaVersion,
    workspaces: layout.workspaces.map((ws) => ({
      id: ws.id,
      name: ws.name,
      ...(ws.icon !== undefined ? { icon: ws.icon } : {}),
      dashboardIds: ws.dashboards.map((d) => d.id)
    }))
  }
}

export async function readWorkspaceTree(db: Db, userId: string): Promise<WorkspaceTreeDoc | null> {
  const row = await readLayout(db, userId)
  return row ? treeOf(row.layout) : null
}

export async function readScreen(db: Db, userId: string, screenId: string): Promise<Dashboard | null> {
  const row = await readLayout(db, userId)
  if (!row) return null
  const at = screenLocation(row.layout, screenId)
  return at ? at.ws.dashboards[at.index]! : null
}

export async function readScreens(db: Db, userId: string): Promise<Map<string, Dashboard>> {
  const out = new Map<string, Dashboard>()
  const row = await readLayout(db, userId)
  for (const ws of row?.layout.workspaces ?? []) {
    for (const d of ws.dashboards) if (d && typeof d === 'object' && Array.isArray(d.widgets)) out.set(d.id, d)
  }
  return out
}

/**
 * Edit ONE screen under compare-and-set: `edit` gets the freshest copy of the screen
 * and may run again after a lost race, so it must derive its change from that copy.
 * Every other screen and workspace in the blob is written back untouched.
 */
export async function updateScreen<T>(
  db: Db,
  userId: string,
  screenId: string,
  edit: (screen: Dashboard) => T,
  hooks?: LayoutWriteHooks
): Promise<{ screen: Dashboard, result: T, rev: number }> {
  let out: { screen: Dashboard, result: T } | null = null
  const { rev } = await mutateLayout(db, userId, (layout) => {
    const at = screenLocation(layout, screenId)
    if (!at) throw new Error('The active screen no longer exists — call list_screens and switch_screen first.')
    const screen = at.ws.dashboards[at.index]!
    assertEditable(screen)
    if (!Array.isArray(screen.widgets)) screen.widgets = []
    out = { screen, result: edit(screen) }
  }, hooks)
  return { ...out!, rev }
}

/** The settings doc for a durable localStorage key: `{ v: <raw string> }`. */
async function readSettingString(db: Db, userId: string, key: string): Promise<string | null> {
  const doc = await readUserDoc<{ v?: unknown }>(db, userId, 'settings', key)
  return typeof doc?.v === 'string' ? doc.v : null
}

export interface ActiveScreenPick {
  workspaceId: string
  screenId: string
}

/**
 * Which screen widget tools act on. Preference order: what the sender's browser said
 * (the screen they were looking at), then the account's last-active pointers, then
 * the first screen of the first workspace. Null only for an account with no tree.
 */
export async function resolveActiveScreen(
  db: Db,
  userId: string,
  hint: { activeScreenId?: string, workspaceId?: string }
): Promise<ActiveScreenPick | null> {
  const tree = await readWorkspaceTree(db, userId)
  if (!tree?.workspaces.length) return null
  const owning = (screenId: string) => tree.workspaces.find((w) => w.dashboardIds.includes(screenId))
  if (hint.activeScreenId) {
    const ws = owning(hint.activeScreenId)
    if (ws) return { workspaceId: ws.id, screenId: hint.activeScreenId }
  }
  const wsId = hint.workspaceId ?? (await readSettingString(db, userId, 'nexow-active-workspace'))
  const ws = tree.workspaces.find((w) => w.id === wsId) ?? tree.workspaces[0]!
  try {
    const raw = await readSettingString(db, userId, 'nexow-active-screen')
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {}
    const picked = map?.[ws.id]
    if (picked && ws.dashboardIds.includes(picked)) return { workspaceId: ws.id, screenId: picked }
  } catch {
    /* fall through */
  }
  const first = ws.dashboardIds[0]
  return first ? { workspaceId: ws.id, screenId: first } : null
}

/** Create an empty screen at the end of `workspaceId` (the first workspace if that one
 *  is gone) — useDashboards.createDashboard's shape — and return it. */
export async function createScreen(db: Db, userId: string, workspaceId: string, name: string, hooks?: LayoutWriteHooks): Promise<Dashboard> {
  const screen: Dashboard = { id: crypto.randomUUID(), name, widgets: [] }
  await mutateLayout(db, userId, (layout) => {
    const ws = layout.workspaces.find((w) => w.id === workspaceId) ?? layout.workspaces[0]
    if (!ws) throw new Error('No workspace to add a screen to')
    ws.dashboards = [...ws.dashboards.filter((d) => d.id !== screen.id), screen]
  }, hooks)
  return screen
}

/**
 * Point the account's "last active screen" at `screenId`. Deliberately the same
 * settings doc the browser writes, and deliberately NOT live-applied by open tabs
 * (see docTypes.ts) — a fresh device opens there; nobody's open window is yanked.
 */
export async function rememberActiveScreen(db: Db, userId: string, pick: ActiveScreenPick): Promise<void> {
  let map: Record<string, string> = {}
  try {
    const raw = await readSettingString(db, userId, 'nexow-active-screen')
    if (raw) map = JSON.parse(raw) as Record<string, string>
  } catch {
    map = {}
  }
  map[pick.workspaceId] = pick.screenId
  await writeUserDocs(db, userId, [
    { collection: 'settings', docId: 'nexow-active-screen', data: { v: JSON.stringify(map) } },
    { collection: 'settings', docId: 'nexow-active-workspace', data: { v: pick.workspaceId } }
  ])
}

/** Every widget on every screen of the tree, with its screen id. */
export async function listAllWidgets(db: Db, userId: string): Promise<{ screenId: string, widget: Widget }[]> {
  const screens = await readScreens(db, userId)
  const out: { screenId: string, widget: Widget }[] = []
  for (const [screenId, d] of screens) for (const w of d.widgets ?? []) out.push({ screenId, widget: w })
  return out
}

// ───────────────────────────── widgets ───────────────────────────────────

export async function readWidgetState(db: Db, userId: string, widgetId: string): Promise<unknown> {
  const doc = await readUserDoc<{ state?: unknown }>(db, userId, 'state', widgetId)
  return doc?.state ?? {}
}

/** The empty widget HEAD doc a fresh box gets (mirrors cloudDb.createWidgetRecord's
 *  head-only write for a codeless widget). */
export async function createWidgetHead(db: Db, userId: string, widgetId: string): Promise<void> {
  await writeUserDocs(db, userId, [{
    collection: 'widget',
    docId: widgetId,
    data: {
      widgetId,
      versions: [],
      activeVersionId: null,
      lineage: { id: crypto.randomUUID(), createdAt: Date.now() }
    }
  }])
}

// ───────────────────────────── links (wires) ─────────────────────────────

export async function listLinks(db: Db, userId: string): Promise<Link[]> {
  const rows = await listUserDocs<Link>(db, userId, 'link')
  return rows.map((r) => r.data).filter((l) => l && typeof l === 'object')
}

// ───────────────────────────── connections ───────────────────────────────

export async function listConnections(db: Db, userId: string): Promise<ConnectionMetaDoc[]> {
  const rows = await listUserDocs<ConnectionMetaDoc>(db, userId, 'connection')
  return rows.map((r) => r.data).filter((c) => c && typeof c.venueId === 'string')
}

/**
 * Decrypt one of the account's connections for a single call. Same vault row the
 * browser reads (`connection:<id>`), same server key (NUXT_SECRETS_KEY); the
 * plaintext is returned to the executor and nowhere else.
 */
export async function openUserConnection(db: Db, userId: string, conn: ConnectionMetaDoc): Promise<OpenedConnection> {
  const { data, error } = await (db as unknown as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (a: string, b: string) => {
          eq: (a: string, b: string) => { maybeSingle: () => Promise<{ data: { ciphertext: string, iv: string } | null, error: unknown }> }
        }
      }
    }
  })
    .from('user_secrets')
    .select('ciphertext, iv')
    .eq('user_id', userId)
    .eq('name', `connection:${conn.id}`)
    .maybeSingle()
  if (error || !data) {
    throw new Error(`The credentials for "${conn.label}" are not in the account vault (privacy mode, or never saved) — background runs cannot use it.`)
  }
  let credentials: Record<string, string>
  try {
    credentials = JSON.parse(await decryptSecret(data.ciphertext, data.iv)) as Record<string, string>
  } catch {
    throw new Error(`Could not decrypt the credentials for "${conn.label}" — reconnect it in the Connections panel.`)
  }
  return {
    providerId: conn.venueId,
    environment: conn.environment ?? null,
    accountId: conn.defaultAccountId ?? conn.accounts?.[0]?.id ?? null,
    credentials
  }
}
