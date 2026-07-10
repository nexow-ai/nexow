// IndexedDB persistence for Copilot conversations — local-first, like agents and
// connections. Records are keyed by conversation `id` and hold the full transcript
// so a thread survives reloads and the History tab can reopen it.
//
// No secrets are stored (the transcript is chat content only), so nothing is sealed.
// As with putAgent, snapshot the reactive transcript to a plain object before put —
// IndexedDB's structured clone throws on a Vue Proxy.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import type { CopilotConversation } from './copilotTypes'

const DB_NAME = 'nexow-copilot'
const DB_VERSION = 1
const STORE = 'conversations'

// Bound the history so a heavy user never grows this without limit; oldest threads
// are pruned past the cap on write.
const MAX_CONVERSATIONS = 200

interface CopilotDBSchema extends DBSchema {
  conversations: {
    key: string
    value: CopilotConversation
    indexes: { updatedAt: number }
  }
}

let dbPromise: Promise<IDBPDatabase<CopilotDBSchema>> | null = null

function db(): Promise<IDBPDatabase<CopilotDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<CopilotDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('updatedAt', 'updatedAt')
        }
      }
    })
  }
  return dbPromise
}

/** All conversations, most-recently-updated first. [] where IndexedDB is absent. */
export async function listConversations(): Promise<CopilotConversation[]> {
  if (typeof indexedDB === 'undefined') return []
  const all = await (await db()).getAllFromIndex(STORE, 'updatedAt')
  return all.reverse()
}

export async function getConversation(id: string): Promise<CopilotConversation | undefined> {
  if (typeof indexedDB === 'undefined') return undefined
  return (await db()).get(STORE, id)
}

/** Insert or replace a conversation. Snapshots the (reactive) record to a plain
 *  object first so the structured clone doesn't throw on a Vue Proxy, then prunes
 *  the oldest past the cap. Returns false if the write was dropped (quota). */
export async function saveConversation(conv: CopilotConversation): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  const plain = JSON.parse(JSON.stringify(conv)) as CopilotConversation
  const conn = await db()
  const ok = await safeIdbWrite(conn.put(STORE, plain), 'your Copilot conversation')
  // Prune oldest beyond the cap (best-effort; never blocks the save result).
  try {
    const count = await conn.count(STORE)
    if (count > MAX_CONVERSATIONS) {
      let excess = count - MAX_CONVERSATIONS
      let cursor = await conn.transaction(STORE, 'readwrite').store.index('updatedAt').openCursor()
      while (cursor && excess > 0) {
        await cursor.delete()
        excess--
        cursor = await cursor.continue()
      }
    }
  } catch {
    // pruning is best-effort
  }
  return ok
}

export async function deleteConversation(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  await (await db()).delete(STORE, id)
}
