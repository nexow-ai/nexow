// IndexedDB persistence for app-level secrets (currently the user's own Anthropic
// API key for "private mode"). Mirrors connectorDb.ts: secrets live here rather
// than in the localStorage dashboards blob, and never leave the browser except —
// in private mode — going straight to api.anthropic.com.

import { openDB, type IDBPDatabase } from 'idb'

const DB_NAME = 'nexow-settings'
const DB_VERSION = 1
const STORE = 'secrets'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) {
    return Promise.reject(new Error('settingsDb is client-only'))
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE)
        }
      }
    })
  }
  return dbPromise
}

export async function getSecret(name: string): Promise<string | undefined> {
  return (await db()).get(STORE, name)
}

export async function setSecret(name: string, value: string): Promise<void> {
  await (await db()).put(STORE, value, name)
}

export async function deleteSecret(name: string): Promise<void> {
  await (await db()).delete(STORE, name)
}
