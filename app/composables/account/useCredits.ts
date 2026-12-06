// The signed-in user's live credit balance + plan, from /api/billing/balance.
//
// Module-level refs make this a singleton (same pattern as useApiKey / useUsage): the
// Account header, Usage tab, prompt UI, Plans tab and the codegen transport all read
// one reactive source. Platform-mode generations call refresh() after the server
// settles the spend; private/BYOK mode never consumes credits and never calls this.
//
// `loaded` distinguishes "unknown" (anonymous / not yet fetched / billing off) from a
// real zero balance, so the UI can hide the credit chip rather than show a scary 0.

import { ref, computed } from 'vue'
import { appearanceTier } from '~/billing/entitlements'
import { setPremiumTier } from '~/billing/premiumTier'

interface BalanceResponse {
  balance: number
  held: number
  available: number
  plan_key: string
  subscription_status: string | null
  current_period_end: string | null
  cancel_at_period_end: boolean
}

const _balance = ref(0)
const _held = ref(0)
const _plan = ref('free')
const _status = ref<string | null>(null)
const _periodEnd = ref<string | null>(null)
const _cancelAtPeriodEnd = ref(false)
const _loaded = ref(false)
let _inflight: Promise<void> | null = null
/** A load has finished at least once (either way) since the last reset. */
let _attempted = false
let _reconcileQueued = false

export function useCredits() {
  const balance = computed(() => _balance.value)
  const held = computed(() => _held.value)
  const available = computed(() => Math.max(0, _balance.value - _held.value))
  const plan = computed(() => _plan.value)
  const status = computed(() => _status.value)
  const periodEnd = computed(() => _periodEnd.value)
  const cancelAtPeriodEnd = computed(() => _cancelAtPeriodEnd.value)
  const loaded = computed(() => _loaded.value)

  /** Fetch the balance. Coalesces concurrent calls; silently no-ops for anonymous
   *  users / an unconfigured billing backend (leaves `loaded` false → UI hides it). */
  async function load(): Promise<void> {
    if (!import.meta.client) return
    if (_inflight) return _inflight
    _inflight = (async () => {
      try {
        const data = await $fetch<BalanceResponse>('/api/billing/balance')
        _balance.value = Number(data.balance ?? 0)
        _held.value = Number(data.held ?? 0)
        _plan.value = data.plan_key || 'free'
        _status.value = data.subscription_status ?? null
        _periodEnd.value = data.current_period_end ?? null
        _cancelAtPeriodEnd.value = !!data.cancel_at_period_end
        _loaded.value = true
        // Plan state is also the premium-UI entitlement — publish the resolved
        // TIER here so the appearance apply layer picks up an upgrade / lapse (and
        // the Supporter↔Sponsor step between them) without its own fetch.
        setPremiumTier(appearanceTier(_plan.value, _status.value))
        queueReconcile()
      } catch {
        // 401 (signed out) / 500 (billing off) — keep defaults, stay "unknown".
      } finally {
        _inflight = null
        _attempted = true
      }
    })()
    return _inflight
  }

  /** Resolves once the plan is known — or once asking has failed (signed out, billing
   *  off), which is as known as it gets. For a gate that would otherwise read the boot
   *  default 'free' and refuse a paying account for good. */
  function ready(): Promise<void> {
    return _loaded.value || _attempted ? Promise.resolve() : load()
  }

  /** Re-fetch after a platform generation settles (fire-and-forget). */
  function refresh(): void {
    void load()
  }

  /** One background pass per session — grant any paid credit packs the webhook missed. */
  function queueReconcile(): void {
    if (!import.meta.client || _reconcileQueued) return
    _reconcileQueued = true
    void $fetch<{ fulfilled: { granted: number }[] }>('/api/billing/reconcile-credits', { method: 'POST' })
      .then((res) => {
        if (res.fulfilled?.length) void load()
      })
      .catch(() => { /* billing off / signed out */ })
  }

  /** Optimistically clear on sign-out so a stale balance never lingers. */
  function reset(): void {
    _balance.value = 0
    _held.value = 0
    _plan.value = 'free'
    _status.value = null
    _periodEnd.value = null
    _cancelAtPeriodEnd.value = false
    _loaded.value = false
    _attempted = false
    _reconcileQueued = false
    setPremiumTier('free')
  }

  return {
    balance,
    held,
    available,
    plan,
    status,
    periodEnd,
    cancelAtPeriodEnd,
    loaded,
    load,
    ready,
    refresh,
    reset
  }
}
