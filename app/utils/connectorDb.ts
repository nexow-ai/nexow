// IndexedDB persistence for data-provider connections. API keys live here (not in
// the localStorage dashboards blob), keyed by provider id. Keys never leave the
// browser except transiting the Nitro proxy for CORS-restricted providers.

import { openDB, type IDBPDatabase } from 'idb'
import type { ProviderConnection } from './providers'

export interface StoredConnection extends ProviderConnection {
  connectedAt: number
}

const DB_NAME = 'nexow-connectors'
const DB_VERSION = 1
const STORE = 'connections'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('connectorDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'providerId' })
        }
      }
    })
  }
  return dbPromise
}

export async function getAllConnections(): Promise<StoredConnection[]> {
  return (await db()).getAll(STORE)
}

export async function saveConnection(conn: ProviderConnection): Promise<StoredConnection> {
  const record: StoredConnection = { ...conn, connectedAt: Date.now() }
  await (await db()).put(STORE, record)
  return record
}

export async function deleteConnection(providerId: string): Promise<void> {
  await (await db()).delete(STORE, providerId)
}
