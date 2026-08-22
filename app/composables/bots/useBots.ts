// Client store for bots. CRUD goes straight to Supabase through the
// RLS-scoped client (a user only ever sees/writes their own rows — same pattern as
// profiles/sync), so there's no server route for create/update/delete. The only
// server routes are execution (/api/bots/run) and codegen
// (/api/bots/generate). State is server-authoritative, so the UI never writes
// state/last_run/next_run — those are advanced by the executor.

import type { Database, Json } from '~/types/database.types'
import type { BotDbSink, BotSpec, BotWebhookSink, Delivery } from '~/bots/contract'
import { startLiveChannel, type LiveChannel } from '~/sync/liveChannel'

export type BotRow = Database['public']['Tables']['bots']['Row']

// One subscription per tab, module-level like useBotRuns / useAgentDeployments: the
// composable is opened by the panel, Mission Control and the inspector, and they must
// share a single channel rather than one each.
let channel: LiveChannel | null = null
let channelUserId: string | null = null
let reloadTimer: ReturnType<typeof setTimeout> | null = null

/** Result of a manual run / dry-run (shape returned by /api/bots/run). */
export interface RunResult {
  mode: 'run' | 'dry-run'
  status: 'ok' | 'error' | 'skipped'
  signals: { topic: string; payload: Record<string, unknown> }[]
  logs: { level: string; message: string; time: number }[]
  error: string | null
  runId?: string | null
  durationMs?: number
}

export function useBots() {
  const supabase = useSupabaseClient<Database>()
  const user = useSupabaseUser()
  // useSupabaseUser() holds the JWT CLAIMS, not a User row — the id is `sub`, and
  // `.id` is undefined. Reading `.id` here dropped user_id from the insert payload
  // entirely, so the row landed with a NULL owner and RLS rejected it (42501).
  const { userId } = useAuth()

  const bots = useState<BotRow[]>('bots', () => [])
  const loading = useState<boolean>('bots-loading', () => false)
  const loaded = useState<boolean>('bots-loaded', () => false)

  async function load() {
    if (!user.value) {
      bots.value = []
      loaded.value = true
      return
    }
    loading.value = true
    try {
      const { data, error } = await supabase
        .from('bots')
        .select('*')
        .order('created_at', { ascending: false })
      if (!error && data) bots.value = data
    } finally {
      loading.value = false
      loaded.value = true
    }
  }

  /** Coalesce bursts: one executor run rewrites state + last_status + next_run_at,
   *  and a peer enabling three bots lands as three events. */
  function scheduleReload() {
    if (reloadTimer) return
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      // Nobody has asked for the fleet in this tab yet (the panel was never opened) —
      // its first load() reads the fresh rows anyway, so don't spend a query here.
      if (loaded.value) void load()
    }, 250)
  }

  /**
   * Subscribe the account's bot rows so the fleet stays live.
   *
   * The list has TWO remote writers and used to observe neither: the account's other
   * devices (create / edit / enable / delete) and the server executor, which owns
   * state/last_run_at/last_status/next_run_at. Without this the panel rendered a
   * snapshot taken when it was last opened — a bot paused on the laptop still showed
   * as running on the phone, and a run that finished server-side was invisible until
   * something called load() by hand.
   *
   * The event payload is deliberately ignored (a spec can be large enough to hit the
   * realtime record cap): every event means "re-read the fleet", which is also what
   * makes DELETEs and the pre-0084 database converge.
   */
  function start(userId: string) {
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop() // switching accounts — the old channel is filtered on the old user
    channelUserId = userId
    channel = startLiveChannel({
      name: `bots:${userId}`,
      client: supabase as unknown as Parameters<typeof startLiveChannel>[0]['client'],
      bind: (ch) =>
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'bots', filter: `user_id=eq.${userId}` },
          () => scheduleReload()
        ),
      // Realtime never replays what a dead socket missed, so the rejoin has to ASK.
      // This is also the backstop for a database that predates migration 0084: with
      // `bots` outside the publication (or without REPLICA IDENTITY FULL, which is
      // what puts user_id in a DELETE's old record) no event arrives at all, and the
      // re-read on every (re)SUBSCRIBE and on wake is what still converges.
      onResync: () => {
        if (channelUserId === userId) scheduleReload()
      }
    })
  }

  function stop() {
    if (reloadTimer) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
    if (channel) {
      channel.stop()
      channel = null
      channelUserId = null
    }
  }

  async function create(input: {
    title: string
    spec: BotSpec
    schedule: string
    delivery: Delivery[]
    dbSink?: BotDbSink | null
    webhookSink?: BotWebhookSink | null
    /** Deploy running immediately (default: saved paused). */
    enabled?: boolean
  }): Promise<BotRow> {
    if (!userId.value) throw new Error('Sign in to create bots')
    const { data, error } = await supabase
      .from('bots')
      .insert({
        user_id: userId.value,
        title: input.title || 'Untitled bot',
        kind: 'processor',
        spec: input.spec as unknown as Json,
        schedule: input.schedule,
        delivery: input.delivery,
        db_sink: (input.dbSink ?? null) as unknown as Json,
        webhook_sink: (input.webhookSink ?? null) as unknown as Json,
        enabled: input.enabled ?? false
      })
      .select('*')
      .single()
    if (error || !data) throw new Error(error?.message ?? 'Could not create the bot')
    bots.value = [data, ...bots.value]
    return data
  }

  async function update(
    id: string,
    patch: Partial<{
      title: string
      schedule: string
      enabled: boolean
      spec: BotSpec
      delivery: Delivery[]
      dbSink: BotDbSink | null
      webhookSink: BotWebhookSink | null
      /** The commit this row's configuration came from (`bot_versions.id`) — see
       *  useBotVersions. Written in the SAME statement as the configuration it points at,
       *  so the row and its history can never name different documents. */
      activeVersion: string | null
    }>
  ): Promise<BotRow> {
    const row: Database['public']['Tables']['bots']['Update'] = { updated_at: new Date().toISOString() }
    if (patch.title !== undefined) row.title = patch.title
    if (patch.activeVersion !== undefined) row.active_version = patch.activeVersion
    if (patch.schedule !== undefined) row.schedule = patch.schedule
    // Flipping the switch is also a health event, and the row has to say so — the
    // executor reads pause_reason to tell "the owner paused this" apart from "I
    // paused this after ten failures", and the panel reads it to decide whether to
    // offer Resume. Turning a bot ON is an explicit "try again": it clears the
    // failure streak and the backoff (a bot backed off six hours would otherwise
    // sit there doing nothing long after the user fixed it) and makes it due now.
    if (patch.enabled !== undefined) {
      row.enabled = patch.enabled
      if (patch.enabled) {
        row.pause_reason = null
        row.paused_at = null
        row.consecutive_failures = 0
        row.next_run_at = new Date().toISOString()
      } else {
        row.pause_reason = 'user'
        row.paused_at = new Date().toISOString()
      }
    }
    // Editing a FAILING bot is the other "try again": a fixed spec deserves a clean
    // slate rather than inheriting the old one's backoff, which could be hours long.
    // A healthy bot's cadence is left alone — an edit is not a reason to run early.
    const current = bots.value.find((c) => c.id === id)
    const wasFailing = (current?.consecutive_failures ?? 0) > 0
    if (wasFailing && (patch.spec !== undefined || patch.dbSink !== undefined || patch.webhookSink !== undefined)) {
      row.consecutive_failures = 0
      row.last_error = null
      row.next_run_at = new Date().toISOString()
    }
    if (patch.delivery !== undefined) row.delivery = patch.delivery
    if (patch.dbSink !== undefined) row.db_sink = patch.dbSink as unknown as Json
    if (patch.webhookSink !== undefined) row.webhook_sink = patch.webhookSink as unknown as Json
    if (patch.spec !== undefined) row.spec = patch.spec as unknown as Json
    const { data, error } = await supabase
      .from('bots')
      .update(row)
      .eq('id', id)
      .select('*')
      .single()
    if (error || !data) throw new Error(error?.message ?? 'Could not update the bot')
    bots.value = bots.value.map((c) => (c.id === id ? data : c))
    return data
  }

  function setEnabled(id: string, enabled: boolean): Promise<BotRow> {
    return update(id, { enabled })
  }

  /** Un-pause a bot the executor auto-paused after a losing streak. Same write as
   *  flipping the switch on — which already clears the streak, drops the backoff
   *  and makes the bot due now — named for what the user is actually doing. */
  function resume(id: string): Promise<BotRow> {
    return update(id, { enabled: true })
  }

  async function remove(id: string): Promise<void> {
    const { error } = await supabase.from('bots').delete().eq('id', id)
    if (error) throw new Error(error.message)
    bots.value = bots.value.filter((c) => c.id !== id)
  }

  /** Run a saved bot now, then refresh its last-run bookkeeping. */
  async function runNow(id: string): Promise<RunResult> {
    const res = await $fetch<RunResult>('/api/bots/run', { method: 'POST', body: { id } })
    await load()
    return res
  }

  /** Execute an unsaved spec once (editor preview) — persists nothing. */
  function dryRun(spec: BotSpec): Promise<RunResult> {
    return $fetch<RunResult>('/api/bots/run', { method: 'POST', body: { spec } })
  }

  return { bots, loading, loaded, load, create, update, setEnabled, resume, remove, runNow, dryRun, start, stop }
}
