// Per-agent run history (agent_runs) for the panel's Runs timeline. Loads the
// recent runs of the selected agent and appends live inserts via one realtime
// channel per tab (notify-then-fetch, 200ms coalesce — run rows carry a capped
// events payload that can still exceed the realtime record cap).
//
// Scoped to ONE agent at a time (the panel shows one agent's runs); switching
// agents refetches. Cloud mode only — privacy mode has no server runs and the
// Test tab's transcripts stay in-memory.

import type { Database } from '~/types/database.types'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import type { AgentRunEvent } from '~/agents/runContract'
import type { TokenUsage } from '~/codegen/usage'

export interface AgentRunRecord {
  id: string
  agentId: string
  kind: 'scheduled' | 'manual' | 'test'
  status: 'ok' | 'error' | 'skipped'
  startedAt: number
  durationMs: number | null
  model: string | null
  summary: string
  events: AgentRunEvent[]
  usage: TokenUsage | null
  error: string | null
}

const PAGE = 50

let channel: LiveChannel | null = null
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

export function useAgentRuns() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const runs = useState<AgentRunRecord[]>('agent-runs', () => [])
  const runsAgentId = useState<string | null>('agent-runs-agent', () => null)
  const loading = useState<boolean>('agent-runs-loading', () => false)

  function mapRow(r: Database['public']['Tables']['agent_runs']['Row']): AgentRunRecord {
    return {
      id: r.id,
      agentId: r.agent_id,
      kind: (r.kind ?? 'scheduled') as AgentRunRecord['kind'],
      status: (r.status ?? 'ok') as AgentRunRecord['status'],
      startedAt: Date.parse(r.started_at),
      durationMs: r.duration_ms,
      model: r.model,
      summary: r.summary ?? '',
      events: Array.isArray(r.events) ? (r.events as unknown as AgentRunEvent[]) : [],
      usage: (r.usage as unknown as TokenUsage | null) ?? null,
      error: r.error
    }
  }

  async function refresh(): Promise<void> {
    const agentId = runsAgentId.value
    const userId = auth.userId.value
    if (!agentId || !userId) return
    const { data, error } = await supabase
      .from('agent_runs')
      .select('*')
      .eq('agent_id', agentId)
      .order('started_at', { ascending: false })
      .limit(PAGE)
    // The selected agent may have changed while the query was in flight.
    if (error || !data || runsAgentId.value !== agentId) return
    runs.value = data.map(mapRow)
  }

  function scheduleRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh()
    }, 200)
  }

  /** Point the timeline at one agent (loads + subscribes on first use). */
  async function watchAgent(agentId: string): Promise<void> {
    const userId = auth.userId.value
    if (!userId) {
      runs.value = []
      runsAgentId.value = agentId
      return
    }
    const switched = runsAgentId.value !== agentId
    runsAgentId.value = agentId
    if (switched) runs.value = []

    if (!channel || channelUserId !== userId) {
      if (channel) {
        channel.stop()
        channel = null
      }
      channelUserId = userId
      channel = startLiveChannel({
        name: `agent-runs:${userId}`,
        client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
        bind: (ch) =>
          ch.on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'agent_runs', filter: `user_id=eq.${userId}` },
            (payload) => {
              const row = payload.new as Database['public']['Tables']['agent_runs']['Row']
              if (row.agent_id === runsAgentId.value) scheduleRefresh()
            }
          ),
        // Runs only ever arrive as INSERTs, so a dropped socket loses them outright —
        // re-read on every rejoin and on wake.
        onResync: () => {
          if (channelUserId === userId) scheduleRefresh()
        }
      })
    }

    loading.value = true
    try {
      await refresh()
    } finally {
      loading.value = false
    }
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
    runs.value = []
    runsAgentId.value = null
  }

  return { runs, loading, watchAgent, refresh, stop }
}
