// The account's replicated state, as a server-side Copilot run sees it.
//
// A run executes with no browser: what the user "has" — screens, widgets,
// connections, wires — is exactly what their user_docs rows say (see
// app/sync/docTypes.ts for the collections). This module is the read/write
// adapter over those rows for the server tool executor. Every write carries a
// server origin so each device's replicator treats it as a foreign change and
// pulls it, and edits to a screen are read-modify-write of ONE doc so a
// concurrent client edit of another screen is never touched.
//
// Credentials never live in user_docs; a connection's secrets are decrypted here
// from the vault (user_secrets) for one call only — the ownerConnection.ts rule.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { TREE_DOC_ID } from '~/sync/docTypes'
import { decryptSecret } from './secretBox'
import type { OpenedConnection } from './cloudConnections'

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

export async function readWorkspaceTree(db: Db, userId: string): Promise<WorkspaceTreeDoc | null> {
  return readUserDoc<WorkspaceTreeDoc>(db, userId, 'workspaces', TREE_DOC_ID)
}

export async function readScreen(db: Db, userId: string, screenId: string): Promise<Dashboard | null> {
  return readUserDoc<Dashboard>(db, userId, 'screen', screenId)
}

export async function readScreens(db: Db, userId: string): Promise<Map<string, Dashboard>> {
  const rows = await listUserDocs<Dashboard>(db, userId, 'screen')
  const out = new Map<string, Dashboard>()
  for (const r of rows) if (r.data && typeof r.data === 'object') out.set(r.docId, r.data)
  return out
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

/** Rewrite one screen doc (read-modify-write by the caller). */
export async function writeScreen(db: Db, userId: string, screen: Dashboard): Promise<void> {
  await writeUserDocs(db, userId, [{ collection: 'screen', docId: screen.id, data: screen }])
}

/** Create a screen in `workspaceId` (tree + empty screen doc), return it. */
export async function createScreen(db: Db, userId: string, workspaceId: string, name: string): Promise<Dashboard> {
  const tree = await readWorkspaceTree(db, userId)
  if (!tree) throw new Error('This account has no workspace yet — open the app once to create one.')
  const ws = tree.workspaces.find((w) => w.id === workspaceId) ?? tree.workspaces[0]
  if (!ws) throw new Error('No workspace to add a screen to')
  const screen: Dashboard = { id: crypto.randomUUID(), name, widgets: [] }
  ws.dashboardIds = [...ws.dashboardIds, screen.id]
  await writeUserDocs(db, userId, [
    { collection: 'screen', docId: screen.id, data: screen },
    { collection: 'workspaces', docId: TREE_DOC_ID, data: tree }
  ])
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
