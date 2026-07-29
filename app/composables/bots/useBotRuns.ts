// The run-history store for the Bots "Mission Control" cockpit. The append-only
// public.bot_runs table (logs + duration + status per execution) is written by the
// executor but was never surfaced on the client; this composable is where it lands.
//
// Two data shapes, matching the stat bar's split (see app/bots/fleetStats.ts):
//   - `runs`: a bounded slice of the most-recent runs (drives the timeline + the
//     inspector sparkline), kept live by a Realtime bridge on INSERTs.
//   - `counts`: exact 24h totals fetched as HEAD count queries (a slice would
//     undercount at fleet scale), bumped locally as live runs stream in.
//
// Lifecycle differs from useBotSignals: signals have an app-wide consumer (widgets
// on any screen) so they subscribe in a plugin; runs are only read inside Mission
// Control, so the channel is lazy-started on first open and torn down on sign-out —
// no always-on channel for users who never open the cockpit. Backed by useState so
// the bridge and the UI share one list; the channel is a module-level singleton.

import type { Database } from '~/types/database.types'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'
import type { FleetCounts } from '~/bots/fleetStats'

export type RunRow = Database['public']['Tables']['bot_runs']['Row']

/** Cap the in-memory buffer so a busy fleet can't grow it unbounded (mirrors the
 *  inbox's MAX_INBOX). Older runs stay in the DB and reload with load(). */
const MAX_RUNS = 500

/** How many recent runs to hydrate on load — enough to fill the timeline window
 *  and every bot's sparkline without pulling the whole history. */
const LOAD_LIMIT = 200

let channel: LiveChannel | null = null
// Which user the live channel is FILTERED on. An account switch moves the user straight
// from A to B without passing through null, so a bare `if (channel) return` would leave
// the channel bound to `user_id=eq.<A>` and Mission Control opened after the switch would
// silently receive no live runs. Track the identity and re-subscribe when it changes
// (the useBotSignals rebind pattern).
let channelUserId: string | null = null

export function useBotRuns() {
  const supabase = useSupabaseClient<Database>()
  const user = useSupabaseUser()

  const runs = useState<RunRow[]>('bot-runs', () => [])
  const counts = useState<FleetCounts>('bot-runs-counts', () => ({ runs24h: 0, errorRuns24h: 0, signals24h: 0 }))
  const loaded = useState<boolean>('bot-runs-loaded', () => false)

  async function load() {
    if (!user.value) {
      runs.value = []
      counts.value = { runs24h: 0, errorRuns24h: 0, signals24h: 0 }
      loaded.value = true
      return
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    // RLS scopes every query to the owner, so no explicit user_id filter is needed.
    const [sliceRes, runsRes, errRes, sigRes] = await Promise.all([
      supabase.from('bot_runs').select('*').order('started_at', { ascending: false }).limit(LOAD_LIMIT),
      supabase.from('bot_runs').select('id', { count: 'exact', head: true }).gte('started_at', since),
      supabase.from('bot_runs').select('id', { count: 'exact', head: true }).eq('status', 'error').gte('started_at', since),
      supabase.from('bot_signals').select('id', { count: 'exact', head: true }).gte('created_at', since)
    ])
    if (sliceRes.data) runs.value = dedupeById(sliceRes.data)
    counts.value = {
      runs24h: runsRes.count ?? 0,
      errorRuns24h: errRes.count ?? 0,
      signals24h: sigRes.count ?? 0
    }
    loaded.value = true
  }

  /** Append a live run (from the Realtime bridge or an optimistic runNow), de-duped
   *  by id, and bump the 24h run counters so the stat bar stays live. */
  function add(run: RunRow) {
    if (runs.value.some((r) => r.id === run.id)) return
    runs.value = [run, ...runs.value].slice(0, MAX_RUNS)
    counts.value = {
      ...counts.value,
      runs24h: counts.value.runs24h + 1,
      errorRuns24h: counts.value.errorRuns24h + (run.status === 'error' ? 1 : 0)
    }
  }

  function start(userId: string) {
    if (channel && channelUserId === userId) return
    if (channel) stop() // switching accounts — the old channel is filtered on the old user
    channelUserId = userId
    channel = startLiveChannel({
      name: `bot-runs:${userId}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch.on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'bot_runs', filter: `user_id=eq.${userId}` },
          (payload) => add(payload.new as RunRow)
        ),
      // Runs are append-only and this feed only ever ADDS, so a dropped socket loses
      // rows outright — re-read the recent window on every rejoin and on wake.
      onResync: () => {
        if (channelUserId === userId) void load()
      }
    })
  }

  function stop() {
    if (channel) {
      channel.stop()
      channel = null
      channelUserId = null
    }
  }

  return { runs, counts, loaded, load, add, start, stop }
}

/** Keep only the first occurrence of each run id, preserving order. */
function dedupeById(rows: RunRow[]): RunRow[] {
  const seen = new Set<string>()
  const out: RunRow[] = []
  for (const r of rows) {
    if (seen.has(r.id)) continue
    seen.add(r.id)
    out.push(r)
  }
  return out
}
