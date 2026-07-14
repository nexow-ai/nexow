// IndexedDB persistence for Copilot conversations — local-first, like agents and
// connections. Records are keyed by conversation `id` and hold the full transcript
// so a thread survives reloads and the History tab can reopen it.
//
// No secrets are stored (the transcript is chat content only), so nothing is sealed.
// As with putAgent, snapshot the reactive transcript to a plain object before put —
// IndexedDB's structured clone throws on a Vue Proxy.
//
// DUAL-BACKEND DISPATCH (the app/widgets/db pattern): in cloud mode each function
// reads/writes the in-memory doc cache + outbox (collection 'copilot', docId =
// conversation id) instead of IndexedDB, with the replication sanitizer below; in
// privacy/local mode the IndexedDB code runs unchanged and keeps full fidelity.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { isCloudMode } from '~/sync/mode'
import { cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDoc } from '~/sync/outbox'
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

// ── Cloud replication sanitizer ────────────────────────────────────────────────
// Attachments inline data: URLs (widget screenshots, uploads) that would bloat a
// jsonb row far past what per-entity replication tolerates. In cloud mode the
// SANITIZED conversation IS the stored version — there is no second full-fidelity
// copy anywhere (IndexedDB isn't used); privacy mode keeps everything verbatim.

/** A data: URL longer than this is stripped from the replicated copy. */
const MAX_CLOUD_DATA_URL_CHARS = 2048
/** Serialized-conversation budget (~800KB); oldest messages drop until it fits. */
const MAX_CLOUD_CONV_CHARS = 800_000

/** Strip heavy inline data: URLs anywhere in the (already plain) message tree. */
function stripHeavyDataUrls(node: unknown): void {
  if (!node || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && value.startsWith('data:') && value.length > MAX_CLOUD_DATA_URL_CHARS) {
      ;(node as Record<string, unknown>)[key] = ''
    } else if (value && typeof value === 'object') {
      stripHeavyDataUrls(value)
    }
  }
}

/** Plain deep clone (a reactive Proxy must never reach the outbox/cache) with the
 *  cloud size caps applied. Exported for the privacy-mode deactivation upload. */
export function sanitizeConversationForCloud(conv: CopilotConversation): CopilotConversation {
  const plain = JSON.parse(JSON.stringify(conv)) as CopilotConversation
  stripHeavyDataUrls(plain.messages)
  while (plain.messages.length > 1 && JSON.stringify(plain).length > MAX_CLOUD_CONV_CHARS) {
    plain.messages.shift()
  }
  return plain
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
  // Cloud reads clone — the cache holds the canonical objects and callers must
  // never mutate them behind the outbox's back.
  if (isCloudMode()) {
    return cacheGetAll<CopilotConversation>('copilot')
      .map((c) => structuredClone(c))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }
  if (typeof indexedDB === 'undefined') return []
  const all = await (await db()).getAllFromIndex(STORE, 'updatedAt')
  return all.reverse()
}

export async function getConversation(id: string): Promise<CopilotConversation | undefined> {
  if (isCloudMode()) {
    const rec = cacheGet<CopilotConversation>('copilot', id)
    return rec ? structuredClone(rec) : undefined
  }
  if (typeof indexedDB === 'undefined') return undefined
  return (await db()).get(STORE, id)
}

/** Insert or replace a conversation. Snapshots the (reactive) record to a plain
 *  object first so the structured clone doesn't throw on a Vue Proxy, then prunes
 *  the oldest past the cap. Returns false if the write was dropped (quota). */
export async function saveConversation(conv: CopilotConversation): Promise<boolean> {
  if (isCloudMode()) {
    enqueueDoc('copilot', conv.id, sanitizeConversationForCloud(conv))
    // Same retention cap as the IDB path: tombstone the oldest past the cap.
    const all = cacheGetAll<CopilotConversation>('copilot')
    if (all.length > MAX_CONVERSATIONS) {
      const excess = [...all]
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, all.length - MAX_CONVERSATIONS)
      for (const old of excess) enqueueDoc('copilot', old.id, null)
    }
    return true
  }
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
  if (isCloudMode()) {
    enqueueDoc('copilot', id, null)
    return
  }
  if (typeof indexedDB === 'undefined') return
  await (await db()).delete(STORE, id)
}
