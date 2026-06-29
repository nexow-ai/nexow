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
      },
      // See widgetDb.getDb: keep a future version bump from deadlocking against a
      // stale tab, and don't cache a failed open for the tab's lifetime.
      blocked() {
        console.warn('[nexow] settingsDb upgrade is blocked by another open Nexow tab — close it to continue.')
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

export async function getSecret(name: string): Promise<string | undefined> {
  return (await db()).get(STORE, name)
}

export async function setSecret(name: string, value: string): Promise<void> {
  await (await db()).put(STORE, value, name)
}

export async function deleteSecret(name: string): Promise<void> {
  await (await db()).delete(STORE, name)
}
