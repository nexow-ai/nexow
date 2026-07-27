// Persistence for Agents + their persistent memory. Records are keyed by the
// agent `id`; memory records share that id (one memory doc per agent), written by
// the Test tab here and by deployed runs server-side (origin 'server:agent-run').
//
// No secrets are stored yet, so (unlike connectionDb) nothing is sealed. If a harness
// later holds a credential, seal just that field with deviceVault the way
// connectionDb does — keep the id key + any indexes in the clear.
//
// DUAL-BACKEND DISPATCH (the app/widgets/db pattern): in cloud mode each function
// reads/writes the in-memory doc cache + outbox (collection 'agent', docId = agent
// id) instead of IndexedDB; in privacy/local mode the IndexedDB code below runs
// unchanged.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { isCloudMode } from '~/sync/mode'
import { cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDoc } from '~/sync/outbox'
import type { Agent } from './contract'

const DB_NAME = 'nexow-agents'
// v2 adds the `memory` store (per-agent persistent memory in privacy mode).
const DB_VERSION = 2
const STORE = 'agents'
const MEMORY_STORE = 'memory'

/** Per-agent persistent memory record (privacy-mode backend; cloud mode stores the
 *  same shape as the 'agent-memory' doc collection, doc_id = agent id). */
export interface AgentMemoryRecord {
  /** The agent id (primary key). */
  id: string
  text: string
  updatedAt: number
}

interface AgentDBSchema extends DBSchema {
  agents: {
    key: string
    value: Agent
  }
  memory: {
    key: string
    value: AgentMemoryRecord
  }
}

let dbPromise: Promise<IDBPDatabase<AgentDBSchema>> | null = null

function db(): Promise<IDBPDatabase<AgentDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<AgentDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          database.createObjectStore(STORE, { keyPath: 'id' })
        }
        if (!database.objectStoreNames.contains(MEMORY_STORE)) {
          database.createObjectStore(MEMORY_STORE, { keyPath: 'id' })
        }
      }
    })
  }
  return dbPromise
}

/** All agents, newest first. Returns [] on the server / where IndexedDB is absent. */
export async function listAgents(): Promise<Agent[]> {
  // Cloud reads clone — the cache holds the canonical objects and callers (Vue
  // reactivity) must never mutate them behind the outbox's back.
  if (isCloudMode()) {
    return cacheGetAll<Agent>('agent')
      .map((a) => structuredClone(a))
      .sort((a, b) => b.createdAt - a.createdAt)
  }
  if (typeof indexedDB === 'undefined') return []
  const all = await (await db()).getAll(STORE)
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

export async function getAgent(id: string): Promise<Agent | undefined> {
  if (isCloudMode()) {
    const rec = cacheGet<Agent>('agent', id)
    return rec ? structuredClone(rec) : undefined
  }
  if (typeof indexedDB === 'undefined') return undefined
  return (await db()).get(STORE, id)
}

/** Insert or replace an agent. Returns false if the write was dropped (quota) and
 *  surfaced to the user via safeIdbWrite.
 *
 *  The input often comes from Vue reactive state (the store spreads `agents.value`),
 *  and IndexedDB's structured clone throws on a reactive Proxy — so snapshot to a
 *  plain, JSON-safe object first (Agents hold only strings/numbers/booleans/objects).
 *  Without this the write silently fails and the change never persists. */
export async function putAgent(agent: Agent): Promise<boolean> {
  if (isCloudMode()) {
    // The JSON snapshot matters in cloud mode too: structuredClone throws on a Vue
    // reactive Proxy, and the outbox/cache must hold a plain deep copy — a live
    // proxy would keep mutating the queued payload behind the outbox's back.
    const plain = JSON.parse(JSON.stringify(agent)) as Agent
    enqueueDoc('agent', plain.id, plain)
    return true
  }
  if (typeof indexedDB === 'undefined') return false
  const plain = JSON.parse(JSON.stringify(agent)) as Agent
  const conn = await db()
  return safeIdbWrite(conn.put(STORE, plain), 'your agent')
}

export async function deleteAgent(id: string): Promise<void> {
  if (isCloudMode()) {
    enqueueDoc('agent', id, null)
    enqueueDoc('agent-memory', id, null)
    return
  }
  if (typeof indexedDB === 'undefined') return
  const conn = await db()
  await conn.delete(STORE, id)
  await conn.delete(MEMORY_STORE, id).catch(() => {})
}

// ── Persistent memory (same dual-backend seam) ──────────────────────────────

/** Read an agent's persistent memory record; null when empty/absent. */
export async function getAgentMemory(id: string): Promise<AgentMemoryRecord | null> {
  if (isCloudMode()) {
    const rec = cacheGet<AgentMemoryRecord>('agent-memory', id)
    return rec ? structuredClone(rec) : null
  }
  if (typeof indexedDB === 'undefined') return null
  return (await (await db()).get(MEMORY_STORE, id)) ?? null
}

/** All memory records (privacy-mode hand-carry into cloud docs on deactivation). */
export async function listAgentMemories(): Promise<AgentMemoryRecord[]> {
  if (isCloudMode()) {
    return cacheGetAll<AgentMemoryRecord>('agent-memory').map((m) => structuredClone(m))
  }
  if (typeof indexedDB === 'undefined') return []
  return (await db()).getAll(MEMORY_STORE)
}

/** Insert or replace an agent's memory. Same JSON-snapshot rule as putAgent. */
export async function putAgentMemory(record: AgentMemoryRecord): Promise<boolean> {
  const plain = JSON.parse(JSON.stringify(record)) as AgentMemoryRecord
  if (isCloudMode()) {
    enqueueDoc('agent-memory', plain.id, plain)
    return true
  }
  if (typeof indexedDB === 'undefined') return false
  const conn = await db()
  return safeIdbWrite(conn.put(MEMORY_STORE, plain), 'your agent memory')
}
