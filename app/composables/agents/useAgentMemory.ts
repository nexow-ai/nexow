// Per-agent persistent memory — the thing the Memory harness stores for real.
// Backed by agentDb's dual-backend seam ('agent-memory' docs in cloud mode, the
// nexow-agents `memory` store in privacy mode), shared between the Test tab and
// deployed runs (the agents:tick runner reads/writes the same doc server-side).
//
// The reactive cache below is a view for the drawer's memory panel; the source of
// truth is the record. Writes are cap-enforced here (AGENT_MEMORY_MAX_CHARS): an
// append that would overflow keeps the NEWEST content by trimming from the head.

import { getAgentMemory, putAgentMemory } from '~/agents/agentDb'
import { capMemoryText } from '~/agents/deployContract'
import { registerCollectionApplier } from '~/sync/replicator'

let remoteApplierRegistered = false

export function useAgentMemory() {
  // agent id → memory text, for reactive display (drawer viewer, char counter).
  const cache = useState<Record<string, string>>('agent-memory-cache', () => ({}))

  // A deployed run's memory_write lands as a remote 'agent-memory' doc — refresh
  // the viewer live so the drawer shows what the scheduled run stored.
  if (import.meta.client && !remoteApplierRegistered) {
    remoteApplierRegistered = true
    registerCollectionApplier('agent-memory', (ids) => {
      for (const id of ids) {
        if (id in cache.value) void load(id)
      }
    })
  }

  /** Load an agent's memory into the reactive cache (and return it). */
  async function load(agentId: string): Promise<string> {
    const rec = await getAgentMemory(agentId).catch(() => null)
    const text = rec?.text ?? ''
    cache.value = { ...cache.value, [agentId]: text }
    return text
  }

  /** Reactive view of one agent's memory ('' until loaded — call load()). */
  function memoryFor(agentId: string): string {
    return cache.value[agentId] ?? ''
  }

  /** Current memory text, loading on first use. */
  async function readMemory(agentId: string): Promise<string> {
    if (agentId in cache.value) return cache.value[agentId]!
    return load(agentId)
  }

  /** Apply a memory write (from the agent's memory_write tool or the drawer
   *  editor). Returns the stored text after capping. */
  async function writeMemory(agentId: string, mode: 'append' | 'replace', text: string): Promise<string> {
    const current = await readMemory(agentId)
    const next = capMemoryText(mode === 'replace' ? text : current ? `${current}\n${text}` : text)
    await putAgentMemory({ id: agentId, text: next, updatedAt: Date.now() })
    cache.value = { ...cache.value, [agentId]: next }
    return next
  }

  /** Wipe an agent's memory (drawer "clear" action). */
  async function clearMemory(agentId: string): Promise<void> {
    await putAgentMemory({ id: agentId, text: '', updatedAt: Date.now() })
    cache.value = { ...cache.value, [agentId]: '' }
  }

  return { load, memoryFor, readMemory, writeMemory, clearMemory }
}
