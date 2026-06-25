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
import { defaultConnectionLabel, type Connection, type ConnectionEnv } from './connectionTypes'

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
  return {
    id: crypto.randomUUID(),
    venueId: old.providerId,
    label: defaultConnectionLabel(old.providerId, environment),
    environment,
    scope: 'both',
    credentials,
    accountId: old.meta?.accountId,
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
      }
    })
  }
  return dbPromise
}

export async function listConnections(): Promise<Connection[]> {
  return (await db()).getAll(STORE)
}

export async function getConnectionsByVenue(venueId: string): Promise<Connection[]> {
  return (await db()).getAllFromIndex(STORE, 'venueId', venueId)
}

/** Insert or update a connection (id is the key, already set on the record). */
export async function saveConnection(conn: Connection): Promise<Connection> {
  await (await db()).put(STORE, conn)
  return conn
}

export async function deleteConnectionById(id: string): Promise<void> {
  await (await db()).delete(STORE, id)
}
