// The three-tier upgrade sheet: Free · Lite (supporter) · Elite (sponsor).
//
// The commercial invariants:
//   • the tier NAMES the user reads are Free/Lite/Elite, while the keys sent to
//     Stripe stay `supporter`/`sponsor` — a rebrand must never reach the API;
//   • the headline grant is DERIVED at this deployment's margin, so a card can't
//     advertise credits the invoice won't grant;
//   • a tier at or below the current plan is not buyable (no checkout-as-downgrade);
//   • the billing toggle must actually change what gets charged;
//   • and a checkout that can't start has to say so — a silent payment button is
//     the worst outcome on this screen.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PlansUpgradeModal from '~/components/account/PlansUpgradeModal.vue'
import { creditsLabel, planCredits } from '~/billing/plans'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'

// A deploy-specific margin, deliberately NOT the library default: the headline grant
// must be derived (what the invoice will grant), never a hardcoded "800K".
const MARGIN = 900

const notices: AppNotice[] = []

// notify() throttles identical titles, and every failure here carries the same one,
// so nudge the clock forward per case.
const realNow = Date.now.bind(Date)
let clockShift = 0
vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockShift)

interface CreditsState {
  plan: Ref<string>
  refresh: ReturnType<typeof vi.fn>
}

const { credits, auth } = vi.hoisted(() => ({
  credits: { refresh: vi.fn() } as unknown as CreditsState,
  auth: { isAuthenticated: { value: true } }
}))
credits.plan = ref('free')

vi.mock('~/composables/account/useCredits', () => ({
  useCredits: () => ({
    plan: credits.plan,
    refresh: credits.refresh,
    load: vi.fn(),
    loaded: ref(true),
    available: ref(0),
    held: ref(0),
    reset: vi.fn()
  })
}))
vi.mock('~/composables/account/useCreditMargin', () => ({ useCreditMargin: () => MARGIN }))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))

let navigatedTo: string | null = null
const state = {
  url: null as string | null,
  error: null as (Error & { statusCode?: number }) | null
}

const fetchMock = vi.fn(async (url: string, opts?: { method?: string, body?: unknown }): Promise<unknown> => {
  expect(url).toBe('/api/billing/checkout')
  expect(opts?.method).toBe('POST')
  if (state.error) throw state.error
  return { url: state.url }
})

const cards = (): HTMLElement[] => [...document.querySelectorAll('[data-plan]')] as HTMLElement[]
const buyButton = (plan: string): HTMLButtonElement | null =>
  document.querySelector(`button[data-buy="${plan}"]`)
const bodyText = (): string => document.body.textContent ?? ''
/** The billing toggle renders as a segmented control of plain buttons. */
function billingButton(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label)
  if (!found) throw new Error(`no billing option "${label}"`)
  return found as HTMLButtonElement
}

let wrapper: VueWrapper | null = null

async function openModal(): Promise<VueWrapper> {
  wrapper = (await mountSuspended(PlansUpgradeModal, { props: { open: false } })) as VueWrapper
  await wrapper.setProps({ open: true })
  await vi.waitFor(() => {
    if (!cards().length) throw new Error('modal body not teleported yet')
  })
  return wrapper
}

beforeEach(() => {
  clockShift += 60_000
  credits.plan.value = 'free'
  auth.isAuthenticated.value = true
  state.url = 'https://checkout.stripe/x'
  state.error = null
  navigatedTo = null
  notices.length = 0
  clearNotifyThrottle()
  registerNotifySink((n) => { notices.push(n) })
  vi.clearAllMocks()
  vi.stubGlobal('$fetch', fetchMock)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      get href() { return navigatedTo ?? 'http://localhost/' },
      set href(v: string) { navigatedTo = v }
    }
  })
})

afterEach(async () => {
  wrapper?.unmount()
  wrapper = null
  await flushPromises()
  vi.unstubAllGlobals()
})

describe('PlansUpgradeModal', () => {
  it('shows all three tiers by their user-facing names', async () => {
    await openModal()

    expect(cards().map(c => c.dataset.plan)).toEqual(['free', 'supporter', 'sponsor'])
    expect(bodyText()).toContain('Free')
    expect(bodyText()).toContain('Lite')
    expect(bodyText()).toContain('Elite')
    // The billing keys are for Stripe, never for the reader.
    expect(bodyText()).not.toContain('Supporter')
    expect(bodyText()).not.toContain('Sponsor')
  })

  // Price alone doesn't sell; the grant and the yearly saving are the pitch.
  it('leads with the derived monthly grant and the yearly saving', async () => {
    await openModal()

    expect(bodyText()).toContain(creditsLabel(planCredits('supporter', MARGIN)))
    expect(bodyText()).toContain(creditsLabel(planCredits('sponsor', MARGIN)))
    // Yearly is 10 months paid: Elite saves 2 × $69.99, Lite 2 × $9.99.
    expect(bodyText()).toMatch(/\$139\.98/)
    expect(bodyText()).toMatch(/\$19\.98/)
    expect(bodyText()).toContain('2 months free')
    expect(bodyText()).toContain('Secure Stripe checkout')
  })

  it('prices yearly per month by default, and switches to the monthly rate on demand', async () => {
    await openModal()

    // 10 × $69.99 / 12
    expect(bodyText()).toMatch(/\$58\.33/)

    billingButton('Monthly').click()
    await vi.waitFor(() => expect(bodyText()).toMatch(/\$69\.99\s*\/mo/))
  })

  it.each([
    ['supporter', 'monthly'],
    ['sponsor', 'monthly'],
    ['supporter', 'yearly'],
    ['sponsor', 'yearly']
  ])('starts a %s %s checkout with the billing key, not the label', async (plan, interval) => {
    await openModal()
    if (interval === 'monthly') {
      billingButton('Monthly').click()
      await vi.waitFor(() => expect(bodyText()).toContain('billed monthly'))
    }

    buyButton(plan)!.click()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await flushPromises()

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ body: { plan, interval } })
    expect(navigatedTo).toBe('https://checkout.stripe/x')
  })

  // Checkout is an upgrade path, not a downgrade one.
  it('offers no purchase for the current plan or anything under it', async () => {
    credits.plan.value = 'supporter'
    await openModal()

    expect(buyButton('supporter')).toBeNull()
    expect(buyButton('sponsor')).not.toBeNull()
    expect(bodyText()).toContain('Your plan')
  })

  it('has nothing left to sell on the top rung', async () => {
    credits.plan.value = 'sponsor'
    await openModal()

    expect(buyButton('supporter')).toBeNull()
    expect(buyButton('sponsor')).toBeNull()
  })

  it('reports a checkout that came back without a URL', async () => {
    state.url = null
    await openModal()
    buyButton('sponsor')!.click()
    await vi.waitFor(() => expect(notices.length).toBeGreaterThan(0))

    expect(notices[0]!.level).toBe('error')
  })

  // Billing not being configured is an operator state, not a user error.
  it('softens a 503 into a notice rather than an error', async () => {
    state.error = Object.assign(new Error('HTTP 503'), { statusCode: 503 })
    await openModal()
    buyButton('sponsor')!.click()
    await vi.waitFor(() => expect(notices.length).toBeGreaterThan(0))

    expect(notices[0]!.level).toBe('info')
  })

  // A stale balance decides which cards are buyable, so it must be re-read on open.
  it('refreshes the plan when it opens', async () => {
    await openModal()
    expect(credits.refresh).toHaveBeenCalled()
  })
})
