// Client store for Agents — local-first (IndexedDB via agentDb), with no server
// round-trip and no auth gate (the contrast with useBots, which is Supabase/RLS
// backed). useState makes the list shared across every component that opens the
// composable; writes go to IndexedDB first, then patch the in-memory array so the
// UI stays in sync. Model + helpers live in app/agents/contract.ts.

import {
  makeAgent,
  configuredCount,
  type Agent,
  type AgentSpec,
  type HarnessConfig,
  type HarnessKey
} from '~/agents/contract'
import { listAgents, putAgent, deleteAgent } from '~/agents/agentDb'
import { registerCollectionApplier } from '~/sync/replicator'

// One registration per tab (the replicator keeps a single applier per collection).
let remoteApplierRegistered = false

export function useAgents() {
  const agents = useState<Agent[]>('agents', () => [])
  const loaded = useState<boolean>('agents-loaded', () => false)

  async function load() {
    agents.value = await listAgents()
    loaded.value = true
  }

  // Cloud mode: another device's agent edits land in the doc cache via the realtime
  // feed; re-read the (already warm) cache so an open panel updates live. When the
  // list was never loaded, the next panel-open load() reads the fresh cache anyway.
  if (import.meta.client && !remoteApplierRegistered) {
    remoteApplierRegistered = true
    registerCollectionApplier('agent', () => {
      if (loaded.value) void load()
    })
  }

  async function create(name = ''): Promise<Agent> {
    const agent = makeAgent(crypto.randomUUID(), name, agents.value.length, Date.now())
    await putAgent(agent)
    agents.value = [agent, ...agents.value]
    return agent
  }

  async function update(
    id: string,
    patch: Partial<Pick<Agent, 'name' | 'accent' | 'icon' | 'spec'>>
  ): Promise<void> {
    const cur = agents.value.find((a) => a.id === id)
    if (!cur) return
    const next: Agent = { ...cur, ...patch, updatedAt: Date.now() }
    await putAgent(next)
    agents.value = agents.value.map((a) => (a.id === id ? next : a))
  }

  /** Merge one harness's config and persist — the radial's light-up path. Passing
   *  `{ enabled: true }` alone lights the ring + connector line. */
  async function setHarness(id: string, key: HarnessKey, cfg: Partial<HarnessConfig>): Promise<void> {
    const cur = agents.value.find((a) => a.id === id)
    if (!cur) return
    const harness = {
      ...cur.spec.harness,
      [key]: { ...cur.spec.harness[key], ...cfg } as HarnessConfig
    }
    const spec: AgentSpec = { ...cur.spec, harness }
    await update(id, { spec })
  }

  /** Set the agent-level instructions (its system prompt / persona) and persist.
   *  Separate from the harness — it's the free-form brief the run composes into the
   *  system prompt (see runContract.composeSystemPrompt). */
  async function setInstructions(id: string, instructions: string): Promise<void> {
    const cur = agents.value.find((a) => a.id === id)
    if (!cur) return
    const spec: AgentSpec = { ...cur.spec, instructions }
    await update(id, { spec })
  }

  async function remove(id: string): Promise<void> {
    await deleteAgent(id)
    agents.value = agents.value.filter((a) => a.id !== id)
  }

  return { agents, loaded, load, create, update, setHarness, setInstructions, remove, configuredCount }
}
