// Cross-device awareness of deployed agents (agent_deployments) + the deploy
// actions. Mirrors the user's deployments into shared state keyed by agent id over
// one realtime channel per tab (the useWidgetBuildJobs pattern, started/stopped
// from plugins/agent-deployments.client.ts).
//
// Events are ADVISORY, notify-then-fetch style: the row carries the whole deploy
// snapshot, which can exceed the realtime record cap, so any event just schedules
// a refetch of the slim status set. Deploy/pause/resume/run-now/undeploy go through
// the service-role routes (the table is owner-read-only) and refresh optimistically
// on return.

import type { Database } from '~/types/database.types'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import type { Agent, AgentTrigger } from '~/agents/contract'
import { buildDeploySpec } from '~/agents/deployContract'

export interface AgentDeploymentInfo {
  enabled: boolean
  pauseReason: 'user' | 'credits' | 'privacy' | null
  cadence: AgentTrigger
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: 'ok' | 'error' | 'skipped' | null
  lastError: string | null
  /** When the live snapshot was last pushed (re-deploy freshness check). */
  deployedAt: number
}

let channel: LiveChannel | null = null
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

/** Quota-exceeded marker thrown by deploy() so the panel can upsell plans. */
export class AgentQuotaError extends Error {
  limit: number
  constructor(limit: number) {
    super('agent quota reached')
    this.name = 'AgentQuotaError'
    this.limit = limit
  }
}

export function useAgentDeployments() {
  const supabase = useSupabaseClient<Database>()
  const deployments = useState<Record<string, AgentDeploymentInfo>>('agent-deployments', () => ({}))
  const loaded = useState<boolean>('agent-deployments-loaded', () => false)

  async function refresh(userId: string): Promise<void> {
    // Never hit PostgREST with an unhydrated identity (`user_id=eq.undefined` → 400).
    if (!userId) return
    const { data, error } = await supabase
      .from('agent_deployments')
      .select('id, enabled, pause_reason, snapshot, next_run_at, last_run_at, last_status, last_error, deployed_at')
      .eq('user_id', userId)
    if (error || !data || channelUserId !== userId) return
    const next: Record<string, AgentDeploymentInfo> = {}
    for (const row of data) {
      const cadence = ((row.snapshot as { cadence?: string } | null)?.cadence ?? 'manual') as AgentTrigger
      next[row.id] = {
        enabled: row.enabled,
        pauseReason: (row.pause_reason ?? null) as AgentDeploymentInfo['pauseReason'],
        cadence,
        nextRunAt: row.next_run_at ? Date.parse(row.next_run_at) : null,
        lastRunAt: row.last_run_at ? Date.parse(row.last_run_at) : null,
        lastStatus: (row.last_status ?? null) as AgentDeploymentInfo['lastStatus'],
        lastError: row.last_error,
        deployedAt: Date.parse(row.deployed_at)
      }
    }
    deployments.value = next
    loaded.value = true
  }

  function scheduleRefresh(userId: string): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh(userId)
    }, 200)
  }

  function start(userId: string): void {
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop()
    channelUserId = userId
    void refresh(userId)
    channel = startLiveChannel({
      name: `agent-deployments:${userId}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'agent_deployments', filter: `user_id=eq.${userId}` },
          () => scheduleRefresh(userId)
        ),
      // Gap recovery: whatever changed while the socket was down comes in via the
      // refetch on (re)subscribe — and on wake, where the socket may have died
      // silently while the tab was frozen.
      onResync: () => {
        if (channelUserId === userId) void refresh(userId)
      }
    })
  }

  function stop(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (channel) {
      channel.stop()
      channel = null
      channelUserId = null
    }
    deployments.value = {}
    loaded.value = false
  }

  function infoFor(agentId: string): AgentDeploymentInfo | null {
    return deployments.value[agentId] ?? null
  }

  /** Deploy (or push edits live for) an agent. Throws AgentQuotaError on the plan
   *  limit so the panel can point at Plans. */
  async function deploy(agent: Agent): Promise<void> {
    const spec = buildDeploySpec(agent)
    try {
      await $fetch('/api/agents/deploy', { method: 'POST', body: { spec } })
    } catch (err) {
      const e = err as { statusCode?: number, data?: { data?: { error?: string, limit?: number } } }
      if (e.statusCode === 403 && e.data?.data?.error === 'agent_quota') {
        throw new AgentQuotaError(Number(e.data.data.limit ?? 0))
      }
      throw err
    }
    if (channelUserId) void refresh(channelUserId)
  }

  async function op(agentId: string, op: 'pause' | 'resume' | 'undeploy' | 'run-now'): Promise<void> {
    await $fetch('/api/agents/deployment', { method: 'POST', body: { agentId, op } })
    if (channelUserId) void refresh(channelUserId)
  }

  return {
    deployments,
    loaded,
    infoFor,
    start,
    stop,
    refresh,
    deploy,
    pause: (id: string) => op(id, 'pause'),
    resume: (id: string) => op(id, 'resume'),
    undeploy: (id: string) => op(id, 'undeploy'),
    runNow: (id: string) => op(id, 'run-now')
  }
}
