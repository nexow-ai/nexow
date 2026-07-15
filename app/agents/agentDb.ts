// IndexedDB persistence for Agents. Agents are local-first (like widgets and
// connections) — created and configured in the browser and staged here until the
// Cloudflare Worker runtime lands. Records are keyed by the agent `id`.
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
const DB_VERSION = 1
const STORE = 'agents'

interface AgentDBSchema extends DBSchema {
  agents: {
    key: string
    value: Agent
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
    return
  }
  if (typeof indexedDB === 'undefined') return
  await (await db()).delete(STORE, id)
}
