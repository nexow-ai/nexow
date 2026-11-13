// Monitor → Backends: the signed-in account's whole fleet of deployed widget backends,
// read straight from the widget_app_* tables through PostgREST. RLS is the gate (the
// deployer may SELECT their own deployments, jobs, runs and usage — 0166); nothing here
// writes a table. The one action, Resume, goes through the same route the Backend tab
// uses (/api/widgets/apps/pause), where the privilege checks live.
//
// Four reads per load: the deployments that are not removed, their jobs, the last 50
// runs across them (newest first) and today's usage rows. Live refresh is the
// useWidgetApp survival kit, copied rather than reinvented: ONE notify-then-fetch
// Realtime channel on widget_app_deployments + widget_app_runs filtered to the
// deployer, a seq'd topic so a resubscribe never collides with the channel still
// tearing down, a generation guard so a stale CLOSED cannot kill its successor, a
// capped 2/5/15/30 s backoff ladder, an onWake refetch, and 200 ms coalescing because a
// job run writes its run row AND the deployment row in the same tick. (widget_app_jobs
// is not in the realtime publication; the executor touches the deployment row on every
// settle, so that notify covers it.)

import type { RealtimeChannel } from '@supabase/supabase-js'
import { getCurrentInstance, onBeforeUnmount, onMounted, watch } from 'vue'
import { onWake } from '~/sync/wake'
import type { Database } from '~/types/database.types'
import type { AppRunLog, AppRunRow, RunStatus } from '~/widgets/apps/api'
import { fleetNeedsAttention, utcDay } from '~/widgets/apps/fleet'

type Tables = Database['public']['Tables']

/** A deployment row with its recursive `Json` columns as `unknown`: held in a Vue ref,
 *  `Json` makes UnwrapRef instantiation explode (TS2589 — see database.types.ts). */
export type FleetDeployment = Omit<Tables['widget_app_deployments']['Row'], 'manifest' | 'limits'> & {
  manifest: unknown
  limits: unknown
}
export type FleetJob = Tables['widget_app_jobs']['Row']
export type FleetUsage = Tables['widget_app_usage']['Row']
/** A run as AppRunsList renders it, plus the deployment it belongs to. */
export interface FleetRun extends AppRunRow {
  deployment_id: string
}

/** How much of the fleet's history the timeline shows. */
export const FLEET_RUNS_LIMIT = 50

const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
const COALESCE_MS = 200

const RUN_COLUMNS = 'id, deployment_id, trigger, name, status, started_at, finished_at, duration_ms, wa_calls, logs, error, caller_id'

export interface UseWidgetAppFleetOptions {
  /** Bind start/stop to the calling component's lifetime (default: true inside one). */
  live?: boolean
}

function errorMessage(e: unknown): string {
  if (e && typeof e === 'object') {
    const data = (e as { data?: { error?: string; message?: string } }).data
    if (data?.error) return data.error
    if (data?.message) return data.message
    const msg = (e as { message?: string }).message
    if (msg) return msg
  }
  return String(e)
}

function toLogs(raw: unknown): AppRunLog[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((l): l is AppRunLog => !!l && typeof l === 'object' && typeof (l as AppRunLog).message === 'string')
}

type RunSelect = Pick<Tables['widget_app_runs']['Row'],
  'id' | 'deployment_id' | 'trigger' | 'name' | 'status' | 'started_at' | 'finished_at' | 'duration_ms' | 'wa_calls' | 'logs' | 'error' | 'caller_id'>

function toRun(row: RunSelect): FleetRun {
  return {
    id: row.id,
    deployment_id: row.deployment_id,
    trigger: row.trigger,
    name: row.name ?? null,
    status: row.status as RunStatus,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    duration_ms: row.duration_ms ?? null,
    wa_calls: row.wa_calls ?? null,
    logs: toLogs(row.logs),
    error: row.error ?? null,
    caller_id: row.caller_id ?? null
  }
}

export function useWidgetAppFleet(options: UseWidgetAppFleetOptions = {}) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  const deployments = ref<FleetDeployment[]>([])
  const jobsByDeployment = ref<Record<string, FleetJob[]>>({})
  const runs = ref<FleetRun[]>([])
  const usageToday = ref<FleetUsage[]>([])
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref<string | null>(null)
  /** The deployment whose Resume is in flight. */
  const busy = ref<string | null>(null)

  // Health is time-dependent (a job becomes "stalled" by the clock alone), so the
  // count re-derives on the shared 30 s tick inside a component, and on every load
  // outside one.
  const inComponent = !!getCurrentInstance()
  const now = inComponent ? useNowTick() : ref(Date.now())

  const needsAttention = computed(() =>
    fleetNeedsAttention(deployments.value, jobsByDeployment.value, now.value)
  )

  // Generation guard: only the newest load may write the refs.
  let seq = 0

  function reset(): void {
    deployments.value = []
    jobsByDeployment.value = {}
    runs.value = []
    usageToday.value = []
  }

  async function load(): Promise<void> {
    const userId = auth.userId.value
    const gen = ++seq
    if (!userId) {
      reset()
      error.value = null
      loaded.value = true
      return
    }
    loading.value = true
    try {
      const dep = await supabase
        .from('widget_app_deployments')
        .select('*')
        .eq('deployer_id', userId)
        .neq('status', 'removed')
        .order('created_at', { ascending: true })
      if (gen !== seq) return
      if (dep.error) throw dep.error
      const rows = (dep.data ?? []) as FleetDeployment[]
      const ids = rows.map((d) => d.id)

      let jobs: FleetJob[] = []
      let recent: FleetRun[] = []
      let usage: FleetUsage[] = []
      if (ids.length) {
        const [jobRes, runRes, usageRes] = await Promise.all([
          supabase.from('widget_app_jobs').select('*').in('deployment_id', ids),
          supabase
            .from('widget_app_runs')
            .select(RUN_COLUMNS)
            .eq('deployer_id', userId)
            .in('deployment_id', ids)
            .order('started_at', { ascending: false })
            .limit(FLEET_RUNS_LIMIT),
          supabase.from('widget_app_usage').select('*').in('deployment_id', ids).eq('day', utcDay())
        ])
        if (gen !== seq) return
        if (jobRes.error) throw jobRes.error
        if (runRes.error) throw runRes.error
        if (usageRes.error) throw usageRes.error
        jobs = (jobRes.data ?? []) as FleetJob[]
        recent = ((runRes.data ?? []) as unknown as RunSelect[]).map(toRun)
        usage = (usageRes.data ?? []) as FleetUsage[]
      }

      const byDeployment: Record<string, FleetJob[]> = {}
      for (const job of jobs) (byDeployment[job.deployment_id] ??= []).push(job)
      for (const list of Object.values(byDeployment)) list.sort((a, b) => a.name.localeCompare(b.name))

      deployments.value = rows
      jobsByDeployment.value = byDeployment
      runs.value = recent
      usageToday.value = usage
      error.value = null
      loaded.value = true
      if (!inComponent) now.value = Date.now()
    } catch (e) {
      if (gen !== seq) return
      error.value = errorMessage(e)
    } finally {
      if (gen === seq) loading.value = false
    }
  }

  /** Resume a deployment the executor (or the owner) paused — the Backend tab's route. */
  async function resume(deploymentId: string): Promise<boolean> {
    const d = deployments.value.find((row) => row.id === deploymentId)
    if (!d || busy.value) return false
    busy.value = deploymentId
    try {
      const out = await $fetch<{ ok?: boolean; error?: string }>('/api/widgets/apps/pause', {
        method: 'POST',
        body: { lineageId: d.lineage_id, paused: false }
      })
      if (out && out.ok === false) {
        error.value = out.error ?? 'Request failed'
        return false
      }
      await load()
      return true
    } catch (e) {
      error.value = errorMessage(e)
      return false
    } finally {
      busy.value = null
    }
  }

  /** Take a backend down from the list: the only door to one whose widget is on no screen
   *  (removed, or kept only in the library). Same route as the Backend tab's Undeploy. */
  async function undeploy(deploymentId: string): Promise<boolean> {
    const d = deployments.value.find((row) => row.id === deploymentId)
    if (!d || busy.value) return false
    busy.value = deploymentId
    try {
      const out = await $fetch<{ ok?: boolean; reason?: string }>('/api/widgets/apps/undeploy', {
        method: 'POST',
        body: { lineageId: d.lineage_id }
      })
      // notDeployed: someone else (another tab, the sweep) got there first. Same outcome.
      if (out && out.ok === false && out.reason !== 'notDeployed') {
        error.value = out.reason ?? 'Request failed'
        return false
      }
      await load()
      return true
    } catch (e) {
      error.value = errorMessage(e)
      return false
    } finally {
      busy.value = null
    }
  }

  // ---- live refresh (useWidgetApp's survival kit) ----------------------------------
  let channel: RealtimeChannel | null = null
  let channelUserId: string | null = null
  let channelSeq = 0
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let resubTimer: ReturnType<typeof setTimeout> | null = null
  let resubAttempt = 0
  let unbindWake: (() => void) | null = null

  function scheduleRefresh(): void {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void load()
    }, COALESCE_MS)
  }

  function subscribe(userId: string): void {
    const ch = supabase
      .channel(`widget-app-fleet:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'widget_app_deployments', filter: `deployer_id=eq.${userId}` },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'widget_app_runs', filter: `deployer_id=eq.${userId}` },
        scheduleRefresh
      )
    channel = ch
    ch.subscribe((state) => {
      // A callback from a channel this composable already replaced (or a user it no
      // longer serves) must not resubscribe over — or tear down — its successor.
      if (channelUserId !== userId || channel !== ch) return
      if (state === 'SUBSCRIBED') {
        resubAttempt = 0
        void load()
        return
      }
      if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') scheduleResubscribe(userId)
    })
  }

  function scheduleResubscribe(userId: string): void {
    if (resubTimer || channelUserId !== userId) return
    const delay = RESUBSCRIBE_DELAYS_MS[Math.min(resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
    resubAttempt++
    resubTimer = setTimeout(() => {
      resubTimer = null
      if (channelUserId !== userId) return
      rebind(userId)
    }, delay)
  }

  function rebind(userId: string): void {
    const old = channel
    channel = null
    if (old) void supabase.removeChannel(old)
    subscribe(userId)
  }

  function start(): void {
    const userId = auth.userId.value
    if (!userId) {
      void load()
      return
    }
    if (channel && channelUserId === userId) return
    if (channel) stop()
    channelUserId = userId
    void load()
    subscribe(userId)
    unbindWake?.()
    unbindWake = onWake(() => {
      if (channelUserId !== userId) return
      void load()
      const state = (channel as unknown as { state?: string } | null)?.state
      if (state === 'joined' || state === 'joining') return
      if (resubTimer) {
        clearTimeout(resubTimer)
        resubTimer = null
      }
      resubAttempt = 0
      rebind(userId)
    })
  }

  function stop(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (resubTimer) {
      clearTimeout(resubTimer)
      resubTimer = null
    }
    resubAttempt = 0
    unbindWake?.()
    unbindWake = null
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    channelUserId = null
  }

  if (options.live !== false && inComponent) {
    onMounted(start)
    onBeforeUnmount(stop)
    // A reload-free account switch: the fleet (and the channel's filter) follow the
    // new uid instead of showing the previous account's backends.
    watch(() => auth.userId.value, (next, prev) => {
      if (next === prev) return
      stop()
      reset()
      start()
    })
  }

  return {
    deployments,
    jobsByDeployment,
    runs,
    usageToday,
    needsAttention,
    loading,
    loaded,
    error,
    busy,
    refresh: load,
    resume,
    undeploy,
    start,
    stop
  }
}

export type UseWidgetAppFleet = ReturnType<typeof useWidgetAppFleet>
