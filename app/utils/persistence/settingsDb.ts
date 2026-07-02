// IndexedDB persistence for app-level secrets (currently the user's own Anthropic
// API key for "private mode"). Mirrors connectorDb.ts: secrets live here rather
// than in the localStorage dashboards blob, and never leave the browser except —
// in private mode — going straight to api.anthropic.com.

import { openDB, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'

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
  // A dropped key is the worst silent-loss outcome — surface a failed write.
  await safeIdbWrite((await db()).put(STORE, value, name), 'your API key')
}

export async function deleteSecret(name: string): Promise<void> {
  await (await db()).delete(STORE, name)
}

// Backup export/import (SCALABILITY_FINDINGS #27). These are secrets (the BYOK
// Anthropic key), so the bundle only includes them when the user opts in.
export async function exportSecrets(): Promise<{ name: string; value: string }[]> {
  const database = await db()
  const keys = await database.getAllKeys(STORE)
  const out: { name: string; value: string }[] = []
  for (const k of keys) {
    const v = await database.get(STORE, k)
    if (typeof v === 'string') out.push({ name: String(k), value: v })
  }
  return out
}

/** Replace all secrets with the given records, in one transaction. */
export async function importSecrets(rows: { name: string; value: string }[]): Promise<void> {
  const database = await db()
  const tx = database.transaction(STORE, 'readwrite')
  await tx.store.clear()
  await Promise.all(rows.map((r) => tx.store.put(r.value, r.name)))
  await tx.done
}
