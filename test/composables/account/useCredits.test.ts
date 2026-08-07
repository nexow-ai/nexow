// The singleton credit balance every paying surface reads (account header, Usage
// tab, prompt UI, Plans tab, the codegen transport).
//
// What matters is not the arithmetic but the state machine around it:
//   • `loaded` must stay FALSE on a failed/anonymous fetch — the source says the
//     UI hides the chip rather than showing a scary 0, so a swallowed 401 that
//     flipped `loaded` would tell every signed-out visitor they are broke.
//   • load() coalesces concurrent callers into ONE request (five surfaces mount
//     at once on boot).
//   • it is the ONLY writer of the premium appearance tier, including the
//     localStorage mirror the pre-Vue boot splash reads.
//   • the reconcile sweep runs once per session and only re-loads when the
//     webhook actually missed a pack.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useCredits } from '~/composables/account/useCredits'
import {
  PREMIUM_TIER_CACHE_KEY,
  PREMIUM_UI_CACHE_KEY,
  premiumTier,
  premiumUi
} from '~/billing/entitlements'

interface BalanceBody {
  balance?: number
  held?: number
  plan_key?: string
  subscription_status?: string | null
  current_period_end?: string | null
  cancel_at_period_end?: boolean
}

const state = {
  balances: [] as BalanceBody[],
  balanceError: null as Error | null,
  /** Verbatim body, bypassing the defaults — for the "sparse payload" case. */
  rawBalance: null as Record<string, unknown> | null,
  reconcile: { fulfilled: [] as { granted: number }[] } as Record<string, unknown>,
  reconcileError: null as Error | null
}

/** Params declared so `mock.calls[n][0]` is indexable under typecheck. */
const fetchMock = vi.fn(async (url: string, _opts?: Record<string, unknown>): Promise<unknown> => {
  if (url === '/api/billing/reconcile-credits') {
    if (state.reconcileError) throw state.reconcileError
    return state.reconcile
  }
  if (state.balanceError) throw state.balanceError
  if (state.rawBalance) return state.rawBalance
  // Each call consumes the next scripted body; the last one repeats.
  const body = state.balances.length > 1 ? state.balances.shift()! : state.balances[0] ?? {}
  return {
    balance: 0,
    held: 0,
    plan_key: 'free',
    subscription_status: null,
    current_period_end: null,
    cancel_at_period_end: false,
    ...body
  }
})

function balanceCalls(): number {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/billing/balance').length
}

function reconcileCalls(): number {
  return fetchMock.mock.calls.filter(([url]) => url === '/api/billing/reconcile-credits').length
}

/** Let any fire-and-forget reconcile chain settle before assertions/teardown. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useCredits', () => {
  beforeEach(async () => {
    vi.stubGlobal('$fetch', fetchMock)
    // Trailing background work from the previous case must land BEFORE the reset,
    // or it would mutate the singleton mid-test.
    await flush()
    useCredits().reset()
    fetchMock.mockClear()
    localStorage.clear()
    state.balances = [{}]
    state.balanceError = null
    state.rawBalance = null
    state.reconcile = { fulfilled: [] }
    state.reconcileError = null
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hydrates every field the billing UI renders', async () => {
    state.balances = [{
      balance: 1000,
      held: 250,
      plan_key: 'sponsor',
      subscription_status: 'active',
      current_period_end: '2026-09-01T00:00:00Z',
      cancel_at_period_end: true
    }]

    const credits = useCredits()
    await credits.load()

    expect(credits.balance.value).toBe(1000)
    expect(credits.held.value).toBe(250)
    expect(credits.available.value).toBe(750)
    expect(credits.plan.value).toBe('sponsor')
    expect(credits.status.value).toBe('active')
    expect(credits.periodEnd.value).toBe('2026-09-01T00:00:00Z')
    expect(credits.cancelAtPeriodEnd.value).toBe(true)
    expect(credits.loaded.value).toBe(true)
  })

  it('never reports a negative spendable balance when holds exceed it', async () => {
    state.balances = [{ balance: 100, held: 400 }]
    const credits = useCredits()
    await credits.load()
    expect(credits.available.value).toBe(0)
  })

  it('treats a missing plan_key as free', async () => {
    state.balances = [{ balance: 5, plan_key: '' }]
    const credits = useCredits()
    await credits.load()
    expect(credits.plan.value).toBe('free')
    expect(premiumTier.value).toBe('free')
  })

  // The documented reason `loaded` exists: "unknown" must be distinguishable
  // from a real zero, or a signed-out visitor is told they have 0 credits.
  it('stays UNKNOWN when the balance route fails (signed out / billing off)', async () => {
    state.balanceError = new Error('401')
    const credits = useCredits()
    await credits.load()

    expect(credits.loaded.value).toBe(false)
    expect(credits.balance.value).toBe(0)
    expect(credits.plan.value).toBe('free')
  })

  it('recovers on a later load after a failed one (the inflight latch is released)', async () => {
    state.balanceError = new Error('500')
    const credits = useCredits()
    await credits.load()
    expect(credits.loaded.value).toBe(false)

    state.balanceError = null
    state.balances = [{ balance: 42 }]
    await credits.load()
    expect(credits.loaded.value).toBe(true)
    expect(credits.balance.value).toBe(42)
  })

  it('coalesces concurrent callers into a single request', async () => {
    state.balances = [{ balance: 7 }]
    const credits = useCredits()
    await Promise.all([credits.load(), credits.load(), credits.load()])
    expect(balanceCalls()).toBe(1)
    expect(credits.balance.value).toBe(7)
  })

  it('publishes the appearance tier — including the mirror the boot splash reads', async () => {
    state.balances = [{ plan_key: 'supporter', subscription_status: 'active' }]
    const credits = useCredits()
    await credits.load()

    expect(premiumTier.value).toBe('supporter')
    expect(premiumUi.value).toBe(true)
    expect(localStorage.getItem(PREMIUM_TIER_CACHE_KEY)).toBe('supporter')
    expect(localStorage.getItem(PREMIUM_UI_CACHE_KEY)).toBe('1')
  })

  it('drops the tier when a subscription lapses into a terminal state', async () => {
    state.balances = [{ plan_key: 'sponsor', subscription_status: 'active' }]
    const credits = useCredits()
    await credits.load()
    expect(premiumTier.value).toBe('sponsor')

    state.balances = [{ plan_key: 'sponsor', subscription_status: 'canceled' }]
    await credits.load()
    expect(premiumTier.value).toBe('free')
    expect(localStorage.getItem(PREMIUM_TIER_CACHE_KEY)).toBe('free')
  })

  it('runs the reconcile sweep exactly once per session', async () => {
    const credits = useCredits()
    await credits.load()
    await credits.load()
    await flush()
    expect(reconcileCalls()).toBe(1)
  })

  it('re-loads the balance when reconcile granted a pack the webhook missed', async () => {
    state.balances = [{ balance: 10 }, { balance: 5010 }]
    state.reconcile = { fulfilled: [{ granted: 5000 }] }

    const credits = useCredits()
    await credits.load()

    // The sweep's grant has to land in the visible balance, not just in the DB.
    await vi.waitFor(() => expect(credits.balance.value).toBe(5010))
    expect(balanceCalls()).toBe(2)
  })

  it('ignores a reconcile that granted nothing, and survives one that fails', async () => {
    state.balances = [{ balance: 10 }]
    const credits = useCredits()
    await credits.load()
    await flush()
    expect(balanceCalls()).toBe(1)

    credits.reset()
    state.reconcileError = new Error('billing off')
    await credits.load()
    await flush()
    expect(credits.balance.value).toBe(10)
    expect(credits.loaded.value).toBe(true)
  })

  // An older/leaner billing backend can omit fields entirely; the defaults must
  // hold rather than leaking `undefined`/NaN into the chip.
  it('survives a sparse balance payload', async () => {
    state.rawBalance = {}
    state.reconcile = {} // no `fulfilled` key at all

    const credits = useCredits()
    await credits.load()
    await flush()

    expect(credits.balance.value).toBe(0)
    expect(credits.held.value).toBe(0)
    expect(credits.plan.value).toBe('free')
    expect(credits.status.value).toBeNull()
    expect(credits.periodEnd.value).toBeNull()
    expect(credits.cancelAtPeriodEnd.value).toBe(false)
    expect(credits.loaded.value).toBe(true)
    expect(balanceCalls()).toBe(1)
  })

  it('refresh() re-fetches without the caller awaiting it', async () => {
    state.balances = [{ balance: 1 }, { balance: 2 }]
    const credits = useCredits()
    await credits.load()
    expect(credits.balance.value).toBe(1)

    credits.refresh()
    await vi.waitFor(() => expect(credits.balance.value).toBe(2))
  })

  it('reset() clears the balance and the entitlement on sign-out, and re-arms reconcile', async () => {
    state.balances = [{
      balance: 900,
      held: 100,
      plan_key: 'sponsor',
      subscription_status: 'active',
      current_period_end: '2026-09-01T00:00:00Z',
      cancel_at_period_end: true
    }]
    const credits = useCredits()
    await credits.load()
    await flush()
    expect(reconcileCalls()).toBe(1)

    credits.reset()

    expect(credits.balance.value).toBe(0)
    expect(credits.held.value).toBe(0)
    expect(credits.available.value).toBe(0)
    expect(credits.plan.value).toBe('free')
    expect(credits.status.value).toBeNull()
    expect(credits.periodEnd.value).toBeNull()
    expect(credits.cancelAtPeriodEnd.value).toBe(false)
    // Back to "unknown", not "zero": the next account has not been read yet.
    expect(credits.loaded.value).toBe(false)
    expect(premiumTier.value).toBe('free')

    // The next account gets its own reconcile pass.
    state.balances = [{ balance: 3 }]
    await credits.load()
    await flush()
    expect(reconcileCalls()).toBe(2)
  })

  it('shares one state across every call site (it is a singleton, not per-caller state)', async () => {
    state.balances = [{ balance: 123 }]
    const header = useCredits()
    const promptUi = useCredits()
    await header.load()
    expect(promptUi.balance.value).toBe(123)
    expect(promptUi.loaded.value).toBe(true)
  })
})
