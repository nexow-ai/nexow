// The server-side half of a widget's Stats tab: what the widget cost and did (migration 0206),
// read straight from PostgREST under RLS (the owner reads their own rows; nothing here writes).
//
//   series   widget_activity_series → per-bucket totals for the charts (exact counts)
//   events   widget_activity, newest first, keyset-paged → the list a picked node opens
//   runLogs  widget_app_runs by id = the invocation id → a backend run's full log
//   related  rows sharing an invocation → an agent run with its tool calls and AI spend
//
// AI spend made with the user's own key never reaches the server, so the tab also merges the
// usage events this device recorded for the widget (mode 'private'): tokens, no credits.
//
// Deploys ship before migrations: a missing function or table (PGRST202 / PGRST205) sets
// `available` false and the tab says so, instead of showing an error.

import { computed, getCurrentInstance, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { getUsageEvents, type UsageEvent } from '~/account/usageDb'
import type { AppRunLog } from '~/widgets/apps/api'
import type { ActivityCategory, WidgetActivityBucketRow, WidgetActivityEvent } from '~/widgets/stats/activityKinds'
import {
  STATS_RANGE_CONFIG,
  gridFromRows,
  mergePrivateUsage,
  privateUsageEvent,
  privateUsageFor,
  type ActivityGrid,
  type StatsRange
} from '~/widgets/stats/activity'

/** Event rows per page of the list. */
export const ACTIVITY_PAGE = 40

const EVENT_COLUMNS = 'id, scope, widget_id, lineage_id, deployment_id, invocation_id, parent_invocation_id, category, kind, name, status, http_status, duration_ms, wa_calls, model, tokens, credits, mode, caller_id, caller_username, caller_role, summary, details, created_at'

function isMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  if (error.code === 'PGRST202' || error.code === 'PGRST205' || error.code === '42P01' || error.code === '42883') return true
  return /widget_activity/.test(error.message ?? '') && /does not exist|schema cache|could not find/i.test(error.message ?? '')
}

export interface ActivityRunLog {
  status: string
  error: string | null
  durationMs: number | null
  logs: AppRunLog[]
}

export interface UseWidgetActivityInput {
  widgetId: () => string
  lineageId: () => string | null | undefined
  /** More scopes this widget's rows live under (a PC widget's `vm:<key>`). */
  extraScopes?: () => string[]
  /** A new row of this widget arrived over Realtime (coalesced). The caller refetches. */
  onLive?: () => void
}

/** Realtime events within this window become one refetch. */
const LIVE_COALESCE_MS = 1500
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

export function useWidgetActivity(input: UseWidgetActivityInput) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /** The scope keys this widget's rows are filed under (0206): its lineage, w:<id>, and any
   *  extra (a PC widget's vm:<key>). */
  const scopes = computed(() => {
    const out = [`w:${input.widgetId()}`]
    const lineage = input.lineageId()
    if (lineage) out.unshift(lineage)
    for (const extra of input.extraScopes?.() ?? []) if (extra && !out.includes(extra)) out.push(extra)
    return out
  })

  const signedIn = computed(() => !!auth.userId.value)
  /** False until 0206 is applied (or while signed out): the server half is unavailable. */
  const available = ref(true)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const grid = shallowRef<ActivityGrid>(new Map())
  const privateEvents = shallowRef<UsageEvent[]>([])
  let seriesSeq = 0

  /** Reload the chart totals for a window. Keeps the previous grid while it loads. */
  async function loadSeries(range: StatsRange, since: number): Promise<void> {
    const { bucketMs, buckets } = STATS_RANGE_CONFIG[range]
    const until = since + bucketMs * buckets
    const gen = ++seriesSeq
    loading.value = true
    try {
      let rows: WidgetActivityBucketRow[] = []
      if (signedIn.value) {
        const { data, error: err } = await supabase.rpc('widget_activity_series', {
          p_scopes: scopes.value,
          p_since: new Date(since).toISOString(),
          p_until: new Date(until).toISOString(),
          p_bucket_secs: Math.round(bucketMs / 1000)
        })
        if (gen !== seriesSeq) return
        if (err) {
          if (isMissing(err)) available.value = false
          else throw err
        } else {
          available.value = true
          rows = (data ?? []) as WidgetActivityBucketRow[]
        }
      } else {
        available.value = false
      }
      const local = privateUsageFor(await getUsageEvents().catch(() => [] as UsageEvent[]), input.widgetId())
      if (gen !== seriesSeq) return
      privateEvents.value = local
      grid.value = mergePrivateUsage(gridFromRows(rows, since, bucketMs, buckets), local, since, bucketMs, buckets)
      error.value = null
    } catch (err) {
      if (gen !== seriesSeq) return
      error.value = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)
    } finally {
      if (gen === seriesSeq) loading.value = false
    }
  }

  // ---- the event list ----------------------------------------------------------------

  const events = ref<WidgetActivityEvent[]>([]) as Ref<WidgetActivityEvent[]>
  const eventsLoading = ref(false)
  const hasMore = ref(false)
  let eventsSeq = 0
  let window_: { from: number; to: number; category: ActivityCategory | null } | null = null

  async function fetchPage(from: number, to: number, category: ActivityCategory | null, cursor: WidgetActivityEvent | null): Promise<WidgetActivityEvent[]> {
    if (!signedIn.value || !available.value) return []
    let q = supabase
      .from('widget_activity')
      .select(EVENT_COLUMNS)
      .in('scope', scopes.value)
      .gte('created_at', new Date(from).toISOString())
      .lt('created_at', new Date(to).toISOString())
    if (category) q = q.eq('category', category)
    if (cursor) {
      // Keyset on (created_at, id): rows of one batch can share a millisecond. ISO stamps are
      // double-quoted because ':' is reserved in PostgREST's or= grammar.
      q = q.or(`created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt.${cursor.id})`)
    }
    const { data, error: err } = await q
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(ACTIVITY_PAGE)
    if (err) {
      if (isMissing(err)) {
        available.value = false
        return []
      }
      throw err
    }
    return (data ?? []) as unknown as WidgetActivityEvent[]
  }

  /** The private-key spend of this window (it has no server rows), as list entries. */
  function localEventsIn(from: number, to: number, category: ActivityCategory | null): WidgetActivityEvent[] {
    if (category && category !== 'ai') return []
    return privateEvents.value
      .filter((e) => e.time >= from && e.time < to)
      .map((e) => privateUsageEvent(e, input.widgetId()))
  }

  /** Load the newest events of [from, to), optionally one category. Replaces the list. */
  async function loadEvents(from: number, to: number, category: ActivityCategory | null = null): Promise<void> {
    const gen = ++eventsSeq
    window_ = { from, to, category }
    eventsLoading.value = true
    try {
      const page = await fetchPage(from, to, category, null)
      if (gen !== eventsSeq) return
      const merged = [...page, ...localEventsIn(from, to, category)]
      merged.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
      events.value = merged
      hasMore.value = page.length === ACTIVITY_PAGE
      error.value = null
    } catch (err) {
      if (gen !== eventsSeq) return
      error.value = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)
    } finally {
      if (gen === eventsSeq) eventsLoading.value = false
    }
  }

  /** The next page of the current list. */
  async function loadMore(): Promise<void> {
    if (!window_ || !hasMore.value || eventsLoading.value) return
    const cursor = [...events.value].reverse().find((e) => !e.id.startsWith('local:')) ?? null
    if (!cursor) return
    const gen = ++eventsSeq
    eventsLoading.value = true
    try {
      const page = await fetchPage(window_.from, window_.to, window_.category, cursor)
      if (gen !== eventsSeq) return
      const seen = new Set(events.value.map((e) => e.id))
      events.value = [...events.value, ...page.filter((e) => !seen.has(e.id))]
      hasMore.value = page.length === ACTIVITY_PAGE
    } catch (err) {
      if (gen !== eventsSeq) return
      error.value = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)
    } finally {
      if (gen === eventsSeq) eventsLoading.value = false
    }
  }

  // ---- one event's extras --------------------------------------------------------------

  /** A backend run's full log (widget_app_runs.id = the invocation id), or null. */
  async function loadRunLog(invocationId: string): Promise<ActivityRunLog | null> {
    const { data, error: err } = await supabase
      .from('widget_app_runs')
      .select('status, error, duration_ms, logs')
      .eq('id', invocationId)
      .maybeSingle()
    if (err || !data) return null
    const row = data as { status: string; error: string | null; duration_ms: number | null; logs: unknown }
    return { status: row.status, error: row.error, durationMs: row.duration_ms, logs: Array.isArray(row.logs) ? (row.logs as AppRunLog[]) : [] }
  }

  /** Rows of the same invocation tree: the run, the AI it spent, the tools it called. */
  async function loadRelated(event: WidgetActivityEvent): Promise<WidgetActivityEvent[]> {
    const ids = [event.invocation_id, event.parent_invocation_id].filter((v): v is string => !!v)
    if (!ids.length || !signedIn.value) return []
    const filter = ids.flatMap((id) => [`invocation_id.eq.${id}`, `parent_invocation_id.eq.${id}`]).join(',')
    const { data, error: err } = await supabase
      .from('widget_activity')
      .select(EVENT_COLUMNS)
      .or(filter)
      .order('created_at', { ascending: true })
      .limit(50)
    if (err) return []
    return ((data ?? []) as unknown as WidgetActivityEvent[]).filter((e) => e.id !== event.id)
  }

  // ---- live push --------------------------------------------------------------------
  // 0206 puts widget_activity in the Realtime publication (RLS applies): a new row of this
  // widget triggers one coalesced refetch. The caller's 30 s poll stays as the fallback, so
  // a channel that drops only costs latency. On a database without 0206 the channel reports
  // SUBSCRIBED and then nothing arrives, which is harmless.

  let channel: RealtimeChannel | null = null
  let channelSeq = 0
  let liveTimer: ReturnType<typeof setTimeout> | null = null
  let resubTimer: ReturnType<typeof setTimeout> | null = null
  let resubAttempt = 0
  let subscribedFor: string | null = null

  function onRow(payload: { new?: { scope?: unknown } }) {
    const scope = payload?.new?.scope
    if (typeof scope !== 'string' || !scopes.value.includes(scope)) return
    if (liveTimer) return
    liveTimer = setTimeout(() => {
      liveTimer = null
      input.onLive?.()
    }, LIVE_COALESCE_MS)
  }

  function unsubscribe() {
    if (resubTimer) clearTimeout(resubTimer)
    resubTimer = null
    const old = channel
    channel = null
    subscribedFor = null
    if (old) void supabase.removeChannel(old)
  }

  function subscribe(userId: string) {
    unsubscribe()
    subscribedFor = userId
    const ch = supabase
      .channel(`widget-activity:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes' as never,
        { event: 'INSERT', schema: 'public', table: 'widget_activity', filter: `user_id=eq.${userId}` },
        onRow as never
      )
    channel = ch
    ch.subscribe((state: string) => {
      if (channel !== ch) return
      if (state === 'SUBSCRIBED') {
        resubAttempt = 0
        return
      }
      if ((state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') && !resubTimer && subscribedFor === userId) {
        const delay = RESUBSCRIBE_DELAYS_MS[Math.min(resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
        resubAttempt++
        resubTimer = setTimeout(() => {
          resubTimer = null
          if (subscribedFor === userId) subscribe(userId)
        }, delay)
      }
    })
  }

  if (import.meta.client && input.onLive && getCurrentInstance()) {
    watch(
      () => auth.userId.value,
      (uid) => {
        if (uid) subscribe(uid)
        else unsubscribe()
      },
      { immediate: true }
    )
    onBeforeUnmount(() => {
      if (liveTimer) clearTimeout(liveTimer)
      liveTimer = null
      unsubscribe()
    })
  }

  return {
    scopes,
    signedIn,
    available,
    loading,
    error,
    grid,
    loadSeries,
    events,
    eventsLoading,
    hasMore,
    loadEvents,
    loadMore,
    loadRunLog,
    loadRelated
  }
}
