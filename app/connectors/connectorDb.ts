// IndexedDB persistence for venue connections. Credentials live here (not in the
// localStorage dashboards blob) and never leave the browser except transiting the
// Nitro proxy for CORS-restricted venues.
//
// v2 model: records are keyed by a unique connection `id` (not by venue), so one
// venue can hold MANY connections — a demo and a live account, several
// sub-accounts, etc. A `venueId` index lists all connections for a venue. The
// v1->v2 upgrade rewrites each old per-venue record (keyPath 'providerId') into
// the new id-keyed Connection shape inside the single versionchange transaction.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { defaultConnectionLabel, normalizeConnection, type Connection, type ConnectionEnv } from './connectionTypes'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'

const DB_NAME = 'nexow-connectors'
const DB_VERSION = 2
const STORE = 'connections'

interface ConnectorDBSchema extends DBSchema {
  connections: {
    key: string
    value: Connection
    indexes: { venueId: string }
  }
}

/** The v1 record shape: one connection per venue, keyed by providerId. */
interface LegacyConnection {
  providerId: string
  apiKey: string
  meta?: Record<string, string>
  connectedAt?: number
}

function migrateLegacy(old: LegacyConnection): Connection {
  const env = old.meta?.environment
  const environment: ConnectionEnv = env === 'live' ? 'live' : env === 'practice' ? 'demo' : null
  // apiKey + any non-structural meta carry over as credentials; environment and
  // accountId become structured fields on the connection.
  const credentials: Record<string, string> = { apiKey: old.apiKey ?? '' }
  for (const [k, v] of Object.entries(old.meta ?? {})) {
    if (k !== 'environment' && k !== 'accountId') credentials[k] = String(v)
  }
  const accountId = old.meta?.accountId
  return {
    id: crypto.randomUUID(),
    venueId: old.providerId,
    label: defaultConnectionLabel(old.providerId, environment),
    environment,
    scope: 'both',
    credentials,
    accounts: accountId ? [{ id: accountId }] : [],
    defaultAccountId: accountId,
    status: 'active',
    connectedAt: old.connectedAt ?? Date.now()
  }
}

let dbPromise: Promise<IDBPDatabase<ConnectorDBSchema>> | null = null

function db(): Promise<IDBPDatabase<ConnectorDBSchema>> {
  if (!import.meta.client) {
    return Promise.reject(new Error('connectorDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB<ConnectorDBSchema>(DB_NAME, DB_VERSION, {
      async upgrade(database, oldVersion, _newVersion, tx) {
        // Fresh install — create the v2 store directly.
        if (oldVersion < 1) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('venueId', 'venueId')
          return
        }
        // v1 -> v2: read the old per-venue records via the upgrade transaction
        // BEFORE dropping the store, then re-insert them id-keyed. Only the
        // versionchange tx is awaited, so it stays open across the await.
        if (oldVersion < 2) {
          const legacy = (await tx.objectStore(STORE).getAll()) as unknown as LegacyConnection[]
          database.deleteObjectStore(STORE)
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('venueId', 'venueId')
          for (const old of legacy) {
            await store.put(migrateLegacy(old))
          }
        }
      },
      // See widgetDb.getDb: keep a future version bump from deadlocking against a
      // stale tab, and don't cache a failed open for the tab's lifetime.
      blocked() {
        console.warn('[nexow] connectorDb upgrade is blocked by another open Nexow tab — close it to continue.')
      },
      blocking() {
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        dbPromise = null
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

export async function listConnections(): Promise<Connection[]> {
  // Normalize on read: v2 records persisted before the accounts[] model carried a
  // single `accountId`; fold it into accounts[] so every consumer sees one shape.
  return (await db()).getAll(STORE).then((cs) => cs.map(normalizeConnection))
}

export async function getConnectionsByVenue(venueId: string): Promise<Connection[]> {
  return (await db()).getAllFromIndex(STORE, 'venueId', venueId).then((cs) => cs.map(normalizeConnection))
}

/** Insert or update a connection (id is the key, already set on the record). */
export async function saveConnection(conn: Connection): Promise<Connection> {
  await safeIdbWrite((await db()).put(STORE, conn), 'this connection')
  return conn
}

export async function deleteConnectionById(id: string): Promise<void> {
  await (await db()).delete(STORE, id)
}

// Backup export/import (SCALABILITY_FINDINGS #27). Credentials live here, so the
// bundle only includes these when the user opts in to exporting secrets.
export async function exportConnections(): Promise<Connection[]> {
  return (await db()).getAll(STORE)
}

/** Replace all connections with the given records, in one transaction. */
export async function importConnections(rows: Connection[]): Promise<void> {
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  await tx.store.clear()
  await Promise.all(rows.map((r) => tx.store.put(r)))
  await tx.done
}
