// The Backend tab's model of one widget's deployment: what is deployed, which backend
// THIS copy talks to, and the actions that change either.
//
// Every call goes through the same-origin /api/widgets/apps/* routes with the viewer's
// cookie session; the composable never touches widget_app_* tables directly (RLS would
// let the deployer read them, but the routes are where the status is assembled and where
// the privilege checks live). Live refresh is notify-then-fetch over one Realtime channel
// per mounted tab — the useWidgetBuildJobs survival kit: a seq'd topic so a resubscribe
// never collides with the channel still tearing down, a generation guard so a stale
// CLOSED cannot kill its successor, a capped backoff ladder, an onWake refetch, and 200 ms
// coalescing because a run writes the deployment row AND a run row within the same tick.
//
// The target switch (canonical ↔ own) is the one thing persisted here: it is written to
// the widget head (setWidgetApp) together with a status snapshot, so the canvas copy knows
// which backend to resolve before this tab is ever opened again.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { getCurrentInstance, onBeforeUnmount, onMounted, watch } from 'vue'
import { onWake } from '~/sync/wake'
import { getWidgetRecord, setWidgetApp } from '~/widgets/db'
import { hasAutoTrade, stopAutoTrade } from '~/widgets/autoTrade'
import { manifestTrades } from '~/widgets/apps/manifest'
import { AGENT_MAX_ORDERS_PER_RUN } from '~/agents/deployContract'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import type { WidgetAppStatusState, WidgetAppTarget } from '~/widgets/apps/record'
import {
  describeTarget,
  type AppMember,
  type AppStatusResponse,
  type CallRouteResponse,
  type CanonicalDeployment,
  type DeployResponse,
  type OwnDeployment,
  type RunJobResponse
} from '~/widgets/apps/api'

/** Across every instance, not per instance: the client hands back the existing channel for a
 *  topic it already has, and adding to one already subscribed throws. Two instances for one
 *  widget (the Backend tab, the chat's result card) would otherwise claim the same topic. */
let channelSeq = 0

const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
const COALESCE_MS = 200
/** A status read that failed for a transient reason (network, 5xx, 408/429) is retried on
 *  its own this many times before the tab shows the error with a Retry button. */
const LOAD_RETRY_DELAYS_MS = [1_500, 5_000]

export interface UseWidgetAppOptions {
  /** Subscribe the Realtime channel for the component's lifetime (default: true when
   *  called inside a component). The header badge passes false — it loads on open. */
  live?: boolean
}

interface ActionAnswer {
  ok?: boolean
  error?: string
  message?: string
  issues?: string[]
}

/** What a refused action says. The routes answer `error`, or `message` plus `issues`,
 *  and the message usually already spells the issues out. */
function refusalText(out: ActionAnswer): string {
  const head = out.error ?? out.message ?? 'Request failed'
  return [head, ...(out.issues ?? []).filter((issue) => !head.includes(issue))].join('\n')
}

/** Worth retrying without the user: no answer at all, a server fault, or back-pressure.
 *  A 4xx (signed out, bad lineage) will say the same thing again. */
function transient(e: unknown): boolean {
  const code = (e as { statusCode?: number; status?: number } | null)?.statusCode
    ?? (e as { status?: number } | null)?.status
  return !code || code >= 500 || code === 408 || code === 429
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

export function useWidgetApp(
  widgetId: () => string,
  lineageId: () => string | undefined,
  options: UseWidgetAppOptions = {}
) {
  const supabase = useSupabaseClient()
  const auth = useAuth()
  const orderConfirm = useOrderConfirm()

  const own = ref<OwnDeployment | null>(null)
  const canonical = ref<CanonicalDeployment | null>(null)
  const engine = ref<AppStatusResponse['engine']>(undefined)
  const target = ref<WidgetAppTarget>('canonical')
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref<string | null>(null)
  /** Which action is in flight ('deploy' | 'undeploy' | 'pause' | `job:${name}` | …). */
  const busy = ref<string | null>(null)
  const members = ref<AppMember[]>([])
  const membersLoading = ref(false)
  /** The Realtime channel is joined: deploys, runs and pauses show up without a refresh. */
  const connected = ref(false)

  const jobs = computed(() => own.value?.jobs ?? [])
  const runs = computed(() => own.value?.runs ?? [])
  const secrets = computed(() => own.value?.secrets ?? [])
  const agentRuns = computed(() => own.value?.agentRuns ?? [])
  const agentMemory = computed(() => own.value?.agentMemory ?? [])

  /** This widget's auto-trade consent (WidgetRecord.autoTrade); null until read. */
  const autoTrade = ref<boolean | null>(null)
  /** The deployed app can place orders unattended — it waits for that consent. */
  const trades = computed(() => manifestTrades(own.value?.manifest))
  const needsTradeConsent = computed(() => trades.value && autoTrade.value === false)
  /** What an automatic deploy held for the owner's yes (jobs and routes). */
  const heldCount = computed(() =>
    jobs.value.filter((j) => j.pause_reason === 'approval').length + Object.keys(own.value?.manifest?.heldRoutes ?? {}).length)

  async function readAutoTrade(): Promise<void> {
    autoTrade.value = await hasAutoTrade(widgetId())
  }

  /** The deployment this copy resolves to, and the state it is in. */
  const resolved = computed(() => describeTarget(target.value, own.value, canonical.value))
  const status = computed<WidgetAppStatusState>(() => resolved.value.state)
  const deploymentId = computed<string | null>(() => resolved.value.deploymentId)

  // Generation guard for the async reads: only the newest load may write the refs.
  let seq = 0
  let lastSnapshotKey = ''
  let loadFailed = false
  /** Someone asked for the status. A lineage that arrives LATER asks again — see the
   *  watcher below; a caller that never loads (the badge, until opened) never fetches. */
  let wanted = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0

  function clearRetry(): void {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  async function readTarget(): Promise<void> {
    const record = await getWidgetRecord(widgetId()).catch(() => undefined)
    if (record?.app?.target) target.value = record.app.target
  }

  /** Mirror what we know onto the widget head — best effort, skipped when unchanged. */
  async function snapshot(): Promise<void> {
    const r = resolved.value
    // The copy resolves to the account's own deployment either by choice (target 'own')
    // or because there is no canonical one to defer to — either way its version and
    // error are the facts worth caching on the head.
    const usesOwn = !!r.deploymentId && r.deploymentId === own.value?.id
    const err = usesOwn ? own.value?.status_error ?? undefined : undefined
    const versionId = usesOwn ? own.value?.version_id ?? undefined : undefined
    const key = `${target.value}|${r.deploymentId ?? ''}|${r.state}|${versionId ?? ''}|${err ?? ''}`
    if (key === lastSnapshotKey) return
    lastSnapshotKey = key
    try {
      await setWidgetApp(widgetId(), {
        target: target.value,
        ...(target.value === 'own' && r.deploymentId ? { deploymentId: r.deploymentId } : {}),
        status: {
          state: r.state,
          at: Date.now(),
          ...(versionId ? { versionId } : {}),
          ...(err ? { error: err } : {})
        }
      })
    } catch {
      // The head write is a cache of what the server said; losing it costs one refetch.
    }
  }

  async function load(): Promise<void> {
    wanted = true
    clearRetry()
    const lineage = lineageId()
    const gen = ++seq
    if (!lineage) {
      own.value = null
      canonical.value = null
      loaded.value = true
      return
    }
    loading.value = true
    try {
      const [res] = await Promise.all([
        $fetch<AppStatusResponse>('/api/widgets/apps/status', { query: { lineageId: lineage } }),
        readTarget(),
        readAutoTrade().catch(() => undefined)
      ])
      if (gen !== seq) return
      own.value = res?.own ?? null
      canonical.value = res?.canonical ?? null
      engine.value = res?.engine
      // Clears only what a failed load wrote: a refused deploy's message must outlive
      // the refetch that its own row change triggers.
      if (loadFailed) error.value = null
      loadFailed = false
      retryAttempt = 0
      loaded.value = true
      void snapshot()
    } catch (e) {
      if (gen !== seq) return
      error.value = errorMessage(e)
      loadFailed = true
      if (transient(e) && retryAttempt < LOAD_RETRY_DELAYS_MS.length) {
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (gen === seq) void load()
        }, LOAD_RETRY_DELAYS_MS[retryAttempt++])
      }
    } finally {
      if (gen === seq) loading.value = false
    }
  }

  /** The tab's Retry: a fresh round of automatic retries behind it, too. */
  function retry(): Promise<void> {
    retryAttempt = 0
    return load()
  }

  async function act<T extends ActionAnswer>(
    key: string,
    call: () => Promise<T>
  ): Promise<T | null> {
    if (busy.value) return null
    busy.value = key
    error.value = null
    try {
      const out = await call()
      if (out && out.ok === false) error.value = refusalText(out)
      return out
    } catch (e) {
      error.value = errorMessage(e)
      return null
    } finally {
      busy.value = null
    }
  }

  /** Deploy (or redeploy) the active version — or a specific one. The deployment belongs
   *  to the VIEWER's account, so a successful deploy makes "own" this copy's target when
   *  there is no canonical deployment to defer to. */
  async function deploy(versionId?: string): Promise<boolean> {
    const out = await act('deploy', () =>
      $fetch<DeployResponse>('/api/widgets/apps/deploy', {
        method: 'POST',
        body: { widgetId: widgetId(), ...(versionId ? { versionId } : {}) }
      })
    )
    if (!out?.ok) {
      // A failure after the row existed left it `failed`: show that, not the old state.
      if (out?.deployment) void load()
      return false
    }
    if (out.deployment) {
      own.value = {
        ...(own.value ?? emptyOwn(out.deployment.id)),
        ...out.deployment,
        status: out.deployment.status ?? 'deploying'
      }
    }
    await load()
    return true
  }

  /**
   * The trade & risk warning for this widget. On yes the confirm host writes the consent
   * (WidgetRecord.autoTrade), which the server reads before any of its agents may trade.
   */
  async function allowAutoTrading(): Promise<boolean> {
    const record = await getWidgetRecord(widgetId()).catch(() => undefined)
    const ok = await orderConfirm.requestOrderConfirm({
      kind: 'autoTrade',
      widgetId: widgetId(),
      widgetTitle: record?.meta?.title?.trim() || own.value?.manifest?.name || 'This widget',
      maxOrdersPerRun: own.value?.manifest?.permissions?.trading?.maxOrdersPerRun ?? AGENT_MAX_ORDERS_PER_RUN
    })
    await readAutoTrade().catch(() => undefined)
    return ok
  }

  async function stopAutoTrading(): Promise<void> {
    await stopAutoTrade(widgetId())
    autoTrade.value = false
  }

  /** The owner's yes to what an automatic deploy held back — and, when the app trades,
   *  to the trade & risk warning first: approving a trading agent IS letting it trade. */
  async function approve(): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    let granted = false
    if (trades.value && !(await hasAutoTrade(widgetId()))) {
      if (!(await allowAutoTrading())) return false
      granted = true
    }
    // Only the trade consent was missing: nothing is held on the server.
    if (granted && heldCount.value === 0) return true
    const out = await act('approve', () =>
      $fetch<{ ok: boolean; error?: string }>('/api/widgets/apps/approve', { method: 'POST', body: { lineageId: lineage } })
    )
    if (!out?.ok) return false
    await load()
    return true
  }

  async function undeploy(): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act('undeploy', () =>
      $fetch<{ ok: boolean; error?: string }>('/api/widgets/apps/undeploy', {
        method: 'POST',
        body: { lineageId: lineage }
      })
    )
    if (!out?.ok) return false
    if (own.value) own.value = { ...own.value, status: 'removed' }
    await load()
    return true
  }

  async function pause(paused: boolean): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act('pause', () =>
      $fetch<{ ok: boolean; error?: string }>('/api/widgets/apps/pause', {
        method: 'POST',
        body: { lineageId: lineage, paused }
      })
    )
    if (!out?.ok) return false
    if (own.value) own.value = { ...own.value, status: paused ? 'paused' : 'active', enabled: !paused }
    await load()
    return true
  }

  async function runJob(name: string): Promise<RunJobResponse | null> {
    const lineage = lineageId()
    if (!lineage) return null
    const out = await act(`job:${name}`, () =>
      $fetch<RunJobResponse>('/api/widgets/apps/runJob', {
        method: 'POST',
        body: { lineageId: lineage, name }
      })
    )
    void load()
    return out
  }

  /** Run one declared agent now (app.json `agents`). */
  async function runAgent(agent: string): Promise<RunJobResponse | null> {
    const lineage = lineageId()
    if (!lineage) return null
    const out = await act(`agent:${agent}`, () =>
      $fetch<RunJobResponse>('/api/widgets/apps/agents', { method: 'POST', body: { lineageId: lineage, agent, op: 'run' } })
    )
    void load()
    return out
  }

  async function clearAgentMemory(agent: string): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act(`memory:${agent}`, () =>
      $fetch<{ ok: boolean }>('/api/widgets/apps/agents', { method: 'POST', body: { lineageId: lineage, agent, op: 'clearMemory' } })
    )
    if (!out?.ok) return false
    await load()
    return true
  }

  /** Write (value) or clear (null) a secret. The value goes up once and is never read back. */
  async function putSecret(name: string, value: string | null): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act(`secret:${name}`, () =>
      $fetch<{ ok: boolean; error?: string }>('/api/widgets/apps/secrets', {
        method: 'POST',
        body: { lineageId: lineage, name, value }
      })
    )
    if (!out?.ok) return false
    if (own.value) {
      const rest = own.value.secrets.filter((s) => s.name !== name)
      own.value = {
        ...own.value,
        secrets: [...rest, { name, set: value !== null, updatedAt: new Date().toISOString() }]
      }
    }
    void load()
    return true
  }

  /** Point this copy at the author's canonical deployment or at the account's own. */
  async function setTarget(next: WidgetAppTarget): Promise<void> {
    target.value = next
    lastSnapshotKey = ''
    await snapshot()
  }

  async function callRoute(name: string, input: unknown): Promise<CallRouteResponse> {
    const lineage = lineageId()
    if (!lineage) throw new Error('No lineage')
    const started = Date.now()
    try {
      const body = await $fetch<unknown>('/api/widgets/apps/call', {
        method: 'POST',
        body: { lineageId: lineage, name, input, target: target.value }
      })
      return { status: 200, body, ms: Date.now() - started }
    } catch (e) {
      const status = (e as { statusCode?: number; status?: number }).statusCode
        ?? (e as { status?: number }).status ?? 0
      const data = (e as { data?: unknown }).data
      return { status, body: data ?? errorMessage(e), ms: Date.now() - started }
    }
  }

  async function loadMembers(limit = 100): Promise<void> {
    const lineage = lineageId()
    if (!lineage) return
    membersLoading.value = true
    try {
      const out = await $fetch<AppMember[] | { members?: AppMember[] }>('/api/widgets/apps/members', {
        method: 'POST',
        body: { lineageId: lineage, target: target.value, limit }
      })
      members.value = Array.isArray(out) ? out : out?.members ?? []
    } catch (e) {
      error.value = errorMessage(e)
    } finally {
      membersLoading.value = false
    }
  }

  /** Owner-only moderation, through the same route with an `op`. */
  async function setMemberRole(userId: string, role: string): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act(`member:${userId}`, () =>
      $fetch<{ ok?: boolean; error?: string }>('/api/widgets/apps/members', {
        method: 'POST',
        body: { lineageId: lineage, op: 'setRole', userId, role }
      })
    )
    if (!out || out.ok === false) return false
    members.value = members.value.map((m) => (m.id === userId ? { ...m, role } : m))
    return true
  }

  async function setMemberStatus(userId: string, status: string): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    const out = await act(`member:${userId}`, () =>
      $fetch<{ ok?: boolean; error?: string }>('/api/widgets/apps/members', {
        method: 'POST',
        body: { lineageId: lineage, op: 'setStatus', userId, status }
      })
    )
    if (!out || out.ok === false) return false
    members.value = members.value.map((m) => (m.id === userId ? { ...m, status } : m))
    return true
  }

  // ---- live refresh ----------------------------------------------------------
  let channel: RealtimeChannel | null = null
  let channelUserId: string | null = null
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
      .channel(`widget-app:${widgetId()}:${userId}:${++channelSeq}`)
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
      if (channelUserId !== userId || channel !== ch) return
      if (state === 'SUBSCRIBED') {
        resubAttempt = 0
        connected.value = true
        void load()
        return
      }
      if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') {
        connected.value = false
        scheduleResubscribe(userId)
      }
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
    connected.value = false
    clearRetry()
  }

  // The lineage is read from IndexedDB by whoever mounts this (the panel's version record),
  // so it is routinely `undefined` for the first few frames — and a load in that window
  // answers "nothing deployed" for good. Once anyone has asked, a lineage (or widget) that
  // shows up or changes asks again. This was the Backend / Data tabs' "sometimes it never
  // loads": only a lucky Realtime SUBSCRIBED after the record landed used to repair it.
  watch(
    () => `${widgetId()}|${lineageId() ?? ''}`,
    (key, prev) => {
      if (key === prev || !wanted) return
      // What this holds describes the PREVIOUS lineage (or none): it is not loaded for this
      // one. Leaving `loaded` true here flashed "Not deployed" + Deploy until the read landed.
      seq++
      own.value = null
      canonical.value = null
      loaded.value = false
      if (loadFailed) {
        error.value = null
        loadFailed = false
      }
      lastSnapshotKey = ''
      retryAttempt = 0
      void load()
    }
  )

  if (getCurrentInstance()) {
    if (options.live !== false) {
      onMounted(start)
      onBeforeUnmount(stop)
    } else {
      onBeforeUnmount(clearRetry)
    }
  }

  return {
    engine,
    approve,
    own,
    canonical,
    target,
    status,
    deploymentId,
    jobs,
    runs,
    secrets,
    agentRuns,
    agentMemory,
    autoTrade,
    trades,
    needsTradeConsent,
    heldCount,
    allowAutoTrading,
    stopAutoTrading,
    runAgent,
    clearAgentMemory,
    members,
    membersLoading,
    loading,
    loaded,
    error,
    busy,
    connected,
    load,
    retry,
    deploy,
    undeploy,
    pause,
    runJob,
    putSecret,
    setTarget,
    callRoute,
    loadMembers,
    setMemberRole,
    setMemberStatus,
    start,
    stop
  }
}

export type UseWidgetApp = ReturnType<typeof useWidgetApp>

function emptyOwn(id: string): OwnDeployment {
  return {
    id,
    status: 'deploying',
    status_error: null,
    version_id: null,
    enabled: true,
    pause_reason: null,
    consecutive_failures: 0,
    last_run_at: null,
    last_ok_at: null,
    last_status: null,
    last_error: null,
    deployed_at: null,
    jobs: [],
    runs: [],
    secrets: [],
    membersCount: 0
  }
}
