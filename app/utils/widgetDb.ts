// IndexedDB persistence for agentic widgets. The heavy data — generated code and
// the full prompt/code version history — lives here, keyed by widget id, kept out
// of the localStorage dashboards blob (which stays lean, geometry-only).
//
// Version control: `versions` is append-only; restoring an old prompt/code is just
// setActiveVersion(); iterating from a version threads `parentId`.

import { openDB, type IDBPDatabase } from 'idb'

export interface WidgetVersion {
  id: string
  prompt: string
  code: string
  createdAt: number
  parentId?: string
}

export interface WidgetRecord {
  widgetId: string
  versions: WidgetVersion[]
  activeVersionId: string | null
}

/**
 * A saved, reusable widget in the global library. Closing a non-empty widget
 * archives a snapshot of it here (rather than deleting it), and it can be
 * deployed back onto any screen as an independent copy. Library entries carry
 * no logs — they're keyed by their own id, separate from any canvas instance.
 */
export interface LibraryEntry {
  id: string
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  createdAt: number
  updatedAt: number
}

/** A single console line / runtime error captured from a widget's sandbox. */
export interface WidgetLogEntry {
  level: 'log' | 'warn' | 'error'
  message: string
  time: number
}

const DB_NAME = 'nexow-widgets'
const DB_VERSION = 5
const STORE = 'widgets'
// Logs live in their own store keyed by version id, so appending log lines never
// rewrites the (much heavier) code/version record, and each version keeps its
// own log history.
const LOG_STORE = 'logs'
// Saved/reusable widgets, keyed by their own entry id (see LibraryEntry).
const LIBRARY_STORE = 'library'
// Inter-widget Links, keyed by their own id (see linkDb.ts). Co-located in this
// DB so cascade-deleting a widget's links happens against the same connection.
const LINK_STORE = 'links'
// Per-widget-instance runtime state (a small JSON-safe object the widget code
// persists via ctx.setState), keyed by widget id so it survives reloads. Kept
// out of the version record so frequent state writes never rewrite the code.
const STATE_STORE = 'state'
// Saved/reusable Groups, keyed by their own entry id (see useGroupLibrary).
const GROUP_LIBRARY_STORE = 'groups'
const MAX_LOGS = 500

let dbPromise: Promise<IDBPDatabase> | null = null

/** Shared client-only connection. linkDb.ts reuses this so there's a single
 *  schema owner (the upgrade below) and one open handle. */
export function getDb(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('widgetDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'widgetId' })
        }
        if (!database.objectStoreNames.contains(LOG_STORE)) {
          database.createObjectStore(LOG_STORE, { keyPath: 'versionId' })
        }
        if (!database.objectStoreNames.contains(LIBRARY_STORE)) {
          database.createObjectStore(LIBRARY_STORE, { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains(LINK_STORE)) {
          database.createObjectStore(LINK_STORE, { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains(STATE_STORE)) {
          database.createObjectStore(STATE_STORE, { keyPath: 'widgetId' })
        }
        if (!database.objectStoreNames.contains(GROUP_LIBRARY_STORE)) {
          database.createObjectStore(GROUP_LIBRARY_STORE, { keyPath: 'id' })
        }
      },
      // A future DB_VERSION bump can't proceed while an older tab holds the DB
      // open; without these handlers the new tab's open() hangs forever.
      blocked() {
        console.warn('[nexow] widgetDb upgrade is blocked by another open Nexow tab — close it to continue.')
      },
      blocking() {
        // We're the old connection blocking a newer tab's upgrade. Close so it can
        // proceed; the next getDb() call here reopens at the new version.
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        // Browser killed the connection (e.g. low resources) — drop the handle so
        // the next call reopens instead of reusing a dead one.
        dbPromise = null
      }
    }).catch((err) => {
      // A failed open/upgrade must not poison the cached promise for the tab's
      // lifetime — null it so a reload / next call can retry.
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

// Local alias keeps the rest of this file unchanged.
const db = getDb

/** Random id (UUID where available). Shared with linkDb.ts. */
export function newId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

const uid = newId

export async function getWidgetRecord(widgetId: string): Promise<WidgetRecord | undefined> {
  return (await db()).get(STORE, widgetId)
}

/** The currently active version of a widget, or null if none generated yet. */
export async function getActiveVersion(widgetId: string): Promise<WidgetVersion | null> {
  const rec = await getWidgetRecord(widgetId)
  if (!rec || !rec.activeVersionId) return null
  return rec.versions.find((v) => v.id === rec.activeVersionId) ?? null
}

/** Append a new version and make it active. Returns the created version. */
export async function addVersion(
  widgetId: string,
  input: { prompt: string; code: string; parentId?: string }
): Promise<WidgetVersion> {
  const database = await db()
  const existing: WidgetRecord | undefined = await database.get(STORE, widgetId)
  const version: WidgetVersion = {
    id: uid(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId
  }
  const record: WidgetRecord = existing
    ? { ...existing, versions: [...existing.versions, version], activeVersionId: version.id }
    : { widgetId, versions: [version], activeVersionId: version.id }
  await database.put(STORE, record)
  return version
}

/** Overwrite an existing version's code in place — no new version is appended. */
export async function updateVersionCode(
  widgetId: string,
  versionId: string,
  code: string
): Promise<void> {
  const database = await db()
  const record: WidgetRecord | undefined = await database.get(STORE, widgetId)
  if (!record) return
  const version = record.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  await database.put(STORE, record)
}

/** Restore a previous version (version-control rollback). */
export async function setActiveVersion(widgetId: string, versionId: string): Promise<void> {
  const database = await db()
  const record: WidgetRecord | undefined = await database.get(STORE, widgetId)
  if (!record) return
  if (!record.versions.some((v) => v.id === versionId)) return
  record.activeVersionId = versionId
  await database.put(STORE, record)
}

export async function deleteWidgetRecord(widgetId: string): Promise<void> {
  const database = await db()
  const record: WidgetRecord | undefined = await database.get(STORE, widgetId)
  await database.delete(STORE, widgetId)
  // Drop each version's logs so deleting a widget leaves nothing orphaned.
  if (record) await Promise.all(record.versions.map((v) => database.delete(LOG_STORE, v.id)))
  // Drop the widget's persisted runtime state (keyed by widget id).
  await database.delete(STATE_STORE, widgetId)
  // Cascade: any Link with this widget as an endpoint is meaningless now. Done
  // inline (rather than importing linkDb) to keep this the single DB-schema owner
  // and avoid a module cycle. Every widget-removal path funnels through here.
  const links: { id: string; sourceWidgetId: string; targetWidgetId: string }[] =
    await database.getAll(LINK_STORE)
  await Promise.all(
    links
      .filter((l) => l.sourceWidgetId === widgetId || l.targetWidgetId === widgetId)
      .map((l) => database.delete(LINK_STORE, l.id))
  )
}

interface LogRecord {
  versionId: string
  entries: WidgetLogEntry[]
}

/**
 * Persisted logs for a single version (oldest first), or [] if none. Pass `limit`
 * to load only the most recent N entries (e.g. on widget load, to avoid hydrating
 * a huge backlog).
 */
export async function getVersionLogs(versionId: string, limit?: number): Promise<WidgetLogEntry[]> {
  const rec: LogRecord | undefined = await (await db()).get(LOG_STORE, versionId)
  const entries = rec?.entries ?? []
  return limit && entries.length > limit ? entries.slice(entries.length - limit) : entries
}

/** Replace a version's persisted logs, keeping only the most recent MAX_LOGS. */
export async function saveVersionLogs(versionId: string, entries: WidgetLogEntry[]): Promise<void> {
  const trimmed = entries.length > MAX_LOGS ? entries.slice(entries.length - MAX_LOGS) : entries
  await (await db()).put(LOG_STORE, { versionId, entries: trimmed })
}

/** Forget a version's logs (used by the Logs tab's clear button). */
export async function clearVersionLogs(versionId: string): Promise<void> {
  await (await db()).delete(LOG_STORE, versionId)
}

// ---------------------------------------------------------------------------
// Per-widget runtime state — the small JSON-safe object a widget persists via
// ctx.setState(), restored across reloads (and, best-effort, regenerations).
// Keyed by widget id, so a deployed copy starts fresh and library entries (which
// are reusable templates) carry no state.
// ---------------------------------------------------------------------------

export interface WidgetStateRecord {
  widgetId: string
  state: Record<string, unknown>
}

/** The widget's persisted runtime state, or `{}` if none. */
export async function getWidgetState(widgetId: string): Promise<Record<string, unknown>> {
  const rec: WidgetStateRecord | undefined = await (await db()).get(STATE_STORE, widgetId)
  return rec?.state ?? {}
}

/** Replace a widget's persisted runtime state. */
export async function setWidgetState(widgetId: string, state: Record<string, unknown>): Promise<void> {
  await (await db()).put(STATE_STORE, { widgetId, state })
}

/** Forget a widget's persisted runtime state. */
export async function deleteWidgetState(widgetId: string): Promise<void> {
  await (await db()).delete(STATE_STORE, widgetId)
}

// ---------------------------------------------------------------------------
// Widget library — saved, reusable widgets
// ---------------------------------------------------------------------------

/** Archive a snapshot of a widget's version history into the library. */
export async function saveToLibrary(input: {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
}): Promise<LibraryEntry> {
  const now = Date.now()
  const entry: LibraryEntry = {
    id: uid(),
    title: input.title,
    versions: input.versions,
    activeVersionId: input.activeVersionId,
    createdAt: now,
    updatedAt: now
  }
  await (await db()).put(LIBRARY_STORE, entry)
  return entry
}

/** Every saved widget, most recently updated first. */
export async function getLibrary(): Promise<LibraryEntry[]> {
  const entries: LibraryEntry[] = await (await db()).getAll(LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameLibraryEntry(id: string, title: string): Promise<void> {
  const database = await db()
  const entry: LibraryEntry | undefined = await database.get(LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(LIBRARY_STORE, entry)
}

export async function deleteLibraryEntry(id: string): Promise<void> {
  await (await db()).delete(LIBRARY_STORE, id)
}

// ---------------------------------------------------------------------------
// Group library — saved, reusable groups (a layout + each member's full version
// history, so a saved group can be redeployed as fresh independent widgets).
// ---------------------------------------------------------------------------

/** One member of a saved group: its title, cloned version history, and its
 *  content-relative geometry (so the arrangement is restored on redeploy). */
export interface GroupLibraryMember {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  fx: number
  fy: number
  fw: number
  fh: number
}

export interface GroupLibraryEntry {
  id: string
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
  createdAt: number
  updatedAt: number
}

export async function saveGroupToLibrary(input: {
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
}): Promise<GroupLibraryEntry> {
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: uid(),
    title: input.title,
    layout: input.layout,
    members: input.members,
    createdAt: now,
    updatedAt: now
  }
  await (await db()).put(GROUP_LIBRARY_STORE, entry)
  return entry
}

/** Every saved group, most recently updated first. */
export async function getGroupLibrary(): Promise<GroupLibraryEntry[]> {
  const entries: GroupLibraryEntry[] = await (await db()).getAll(GROUP_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameGroupLibraryEntry(id: string, title: string): Promise<void> {
  const database = await db()
  const entry: GroupLibraryEntry | undefined = await database.get(GROUP_LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(GROUP_LIBRARY_STORE, entry)
}

export async function deleteGroupLibraryEntry(id: string): Promise<void> {
  await (await db()).delete(GROUP_LIBRARY_STORE, id)
}

/**
 * Materialise a fresh widget record for `newWidgetId` by cloning a version
 * history (from a library entry or another widget's live record), giving every
 * version a new id — and re-linking parent chains — so the copy's logs, which
 * are keyed by version id, never collide with the source's.
 */
export async function createWidgetRecord(
  newWidgetId: string,
  versions: WidgetVersion[],
  activeVersionId: string | null
): Promise<void> {
  const idMap = new Map<string, string>()
  for (const v of versions) idMap.set(v.id, uid())
  const cloned: WidgetVersion[] = versions.map((v) => ({
    ...v,
    id: idMap.get(v.id)!,
    parentId: v.parentId ? idMap.get(v.parentId) : undefined
  }))
  const record: WidgetRecord = {
    widgetId: newWidgetId,
    versions: cloned,
    activeVersionId: activeVersionId ? (idMap.get(activeVersionId) ?? null) : null
  }
  await (await db()).put(STORE, record)
}
