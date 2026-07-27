// Client store for bots. CRUD goes straight to Supabase through the
// RLS-scoped client (a user only ever sees/writes their own rows — same pattern as
// profiles/sync), so there's no server route for create/update/delete. The only
// server routes are execution (/api/bots/run) and codegen
// (/api/bots/generate). State is server-authoritative, so the UI never writes
// state/last_run/next_run — those are advanced by the executor.

import type { Database, Json } from '~/types/database.types'
import type { BotDbSink, BotSpec, BotWebhookSink, Delivery } from '~/bots/contract'

export type BotRow = Database['public']['Tables']['bots']['Row']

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
    }>
  ): Promise<BotRow> {
    const row: Database['public']['Tables']['bots']['Update'] = { updated_at: new Date().toISOString() }
    if (patch.title !== undefined) row.title = patch.title
    if (patch.schedule !== undefined) row.schedule = patch.schedule
    if (patch.enabled !== undefined) row.enabled = patch.enabled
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

  return { bots, loading, loaded, load, create, update, setEnabled, remove, runNow, dryRun }
}
