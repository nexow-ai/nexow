// Lite vs Elite upgrade sheet — Free markets as Lite, Sponsor as Elite, and the
// Elite monthly/yearly tiles must start Stripe Checkout for `sponsor` without a
// second confirmation step. A silent failure on a buy button is the worst case.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PlansUpgradeModal from '~/components/account/PlansUpgradeModal.vue'
import { creditsLabel, planCredits } from '~/billing/plans'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'

// A deploy-specific margin, deliberately NOT the library default: the headline grant
// must be DERIVED (what the invoice will grant), never a hardcoded "800K".
const MARGIN = 900

const notices: AppNotice[] = []

const realNow = Date.now.bind(Date)
let clockShift = 0
vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockShift)

interface CreditsState {
  plan: Ref<string>
  refresh: ReturnType<typeof vi.fn>
}

const { credits, auth } = vi.hoisted(() => ({
  credits: {
    refresh: vi.fn()
  } as unknown as CreditsState,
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

const eliteButtons = (): HTMLButtonElement[] =>
  [...document.querySelectorAll('button.buy-btn--elite')] as HTMLButtonElement[]
const yearlyButton = (): HTMLButtonElement =>
  document.querySelector('button.buy-btn--yearly') as HTMLButtonElement
const monthlyButton = (): HTMLButtonElement =>
  document.querySelector('button.buy-btn--monthly') as HTMLButtonElement
const bodyText = (): string => document.body.textContent ?? ''

let wrapper: VueWrapper | null = null

async function openModal(): Promise<VueWrapper> {
  wrapper = (await mountSuspended(PlansUpgradeModal, { props: { open: false } })) as VueWrapper
  await wrapper.setProps({ open: true })
  await vi.waitFor(() => {
    if (!eliteButtons().length) throw new Error('modal body not teleported yet')
  })
  return wrapper
}

beforeEach(() => {
  clockShift += 60_000
  credits.plan.value = 'free'
  auth.isAuthenticated.value = true
  state.url = 'https://checkout.stripe/elite'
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
  it('markets Free as Lite and Sponsor as Elite with both prices on buy tiles', async () => {
    await openModal()

    expect(bodyText()).toContain('Lite')
    expect(bodyText()).toContain('Elite')
    expect(bodyText()).toContain('Free')
    expect(bodyText()).toContain('Sponsor')
    expect(eliteButtons()).toHaveLength(2)
    expect(bodyText()).toMatch(/\$69\.99/)
    // Yearly effective monthly (10 × $69.99 / 12)
    expect(bodyText()).toMatch(/\$58\.33/)
  })

  // Price alone doesn't sell; the grant and the yearly saving are the pitch.
  it('leads with the monthly credit grant and the yearly saving', async () => {
    await openModal()

    // planCredits('sponsor') at THIS deployment's margin, as a compact label.
    expect(bodyText()).toContain(creditsLabel(planCredits('sponsor', MARGIN)))
    // 12 × $69.99 − 10 × $69.99
    expect(bodyText()).toMatch(/\$139\.98/)
    expect(bodyText()).toContain('2 months free')
    expect(bodyText()).toContain('Secure Stripe checkout')
  })

  it('starts a Sponsor monthly checkout from the monthly tile', async () => {
    await openModal()
    await monthlyButton().click()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await flushPromises()

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      body: { plan: 'sponsor', interval: 'monthly' }
    })
    expect(navigatedTo).toBe('https://checkout.stripe/elite')
  })

  it('starts a Sponsor yearly checkout from the hero tile', async () => {
    await openModal()
    await yearlyButton().click()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await flushPromises()

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      body: { plan: 'sponsor', interval: 'yearly' }
    })
    expect(navigatedTo).toBe('https://checkout.stripe/elite')
  })

  it('surfaces a notice when checkout cannot start', async () => {
    state.url = null
    await openModal()
    await yearlyButton().click()
    await vi.waitFor(() => expect(notices.length).toBeGreaterThan(0))
    expect(notices[0]!.level).toBe('error')
  })

  it('disables Elite buy tiles when already on Sponsor', async () => {
    credits.plan.value = 'sponsor'
    await openModal()
    expect(eliteButtons().every(b => b.disabled)).toBe(true)
  })
})
