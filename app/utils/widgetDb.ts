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

const DB_NAME = 'nexow-widgets'
const DB_VERSION = 1
const STORE = 'widgets'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('widgetDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'widgetId' })
        }
      }
    })
  }
  return dbPromise
}

function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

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
  await (await db()).delete(STORE, widgetId)
}
