// @vitest-environment nuxt
//
// The "Add a phone" form inside the empty hero: what each plan is shown, that the
// terms gate the create, and what the server's refusals turn into.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PhoneCreateForm from '~/components/phones/PhoneCreateForm.vue'
import { setPremiumTier } from '~/billing/entitlements'
import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))
vi.mock('~/composables/ui-chrome/useAccount', () => ({ useAccount: () => account }))

const auth = vi.hoisted(() => ({ authenticated: true }))
vi.mock('~/composables/account/useAuth', async (importOriginal) => {
  const { computed } = await import('vue')
  const original = await importOriginal<typeof import('~/composables/account/useAuth')>()
  return {
    ...original,
    useAuth: () => ({
      ...original.useAuth(),
      isAuthenticated: computed(() => auth.authenticated),
      userId: computed(() => (auth.authenticated ? 'u1' : null))
    })
  }
})

const phonesMock = vi.hoisted(() => ({
  countries: vi.fn(),
  create: vi.fn(),
  list: [] as unknown[]
}))
vi.mock('~/composables/phones/usePhones', async (importOriginal) => {
  const { computed } = await import('vue')
  const original = await importOriginal<typeof import('~/composables/phones/usePhones')>()
  return {
    ...original,
    usePhones: () => ({
      list: computed(() => phonesMock.list),
      countries: phonesMock.countries,
      create: phonesMock.create
    })
  }
})

const COUNTRIES = {
  termsVersion: PHONE_TERMS_VERSION,
  minuteCents: 6,
  minuteCredits: 4000,
  countries: [
    { cc: 'US', type: 'local', monthlyCents: 115, monthlyCredits: 76667, available: true },
    { cc: 'GB', type: 'mobile', monthlyCents: 150, monthlyCredits: 100000, available: false }
  ]
}

let wrapper: VueWrapper | null = null

function button(w: VueWrapper, label: string) {
  const btn = w.findAll('button').find((b) => b.text().trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn
}

describe('PhoneCreateForm', () => {
  beforeEach(() => {
    account.openAccountTab.mockClear()
    phonesMock.countries.mockReset().mockResolvedValue(COUNTRIES)
    phonesMock.create.mockReset()
    phonesMock.list = []
    auth.authenticated = true
    setPremiumTier('sponsor')
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('shows the plan lock (and no countries) below Sponsor', async () => {
    for (const tier of ['free', 'supporter'] as const) {
      setPremiumTier(tier)
      wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
      expect(wrapper.text()).toContain('Phones are part of Elite')
      expect(wrapper.find('select').exists()).toBe(false)
      await button(wrapper, 'See plans').trigger('click')
      expect(account.openAccountTab).toHaveBeenCalledWith('plans')
      expect(phonesMock.countries).not.toHaveBeenCalled()
      wrapper.unmount()
      wrapper = null
    }
  })

  it('shows the cap message when the plan is full', async () => {
    phonesMock.list = [{ status: 'ready' }, { status: 'ready' }, { status: 'online' }]
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    expect(wrapper.text()).toContain('Your plan includes 3 phones')
    expect(wrapper.find('select').exists()).toBe(false)
  })

  it('lists the countries with their monthly price and disables the unavailable ones', async () => {
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(wrapper!.findAll('option').length).toBeGreaterThanOrEqual(2))
    const options = wrapper.findAll('option')
    const us = options.find((o) => o.text().includes('United States'))!
    const gb = options.find((o) => o.text().includes('United Kingdom'))!
    expect(us.text()).toContain('$1.15/month')
    expect(us.attributes('disabled')).toBeUndefined()
    expect(gb.text()).toContain('Not available right now')
    expect(gb.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('4,000 credits per minute')
  })

  it('gates Create on the terms checkbox and posts the country + terms version', async () => {
    phonesMock.create.mockResolvedValue({ id: 'p-1', country_code: 'US' })
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(wrapper!.findAll('option').length).toBeGreaterThanOrEqual(2))
    await button(wrapper, 'Continue').trigger('click')
    expect(wrapper.text()).toContain('Phone terms')
    const create = button(wrapper, 'Create phone')
    expect(create.attributes('disabled')).toBeDefined()
    await wrapper.find('input[type="checkbox"]').setValue(true)
    expect(button(wrapper, 'Create phone').attributes('disabled')).toBeUndefined()
    await button(wrapper, 'Create phone').trigger('click')
    await vi.waitFor(() => expect(phonesMock.create).toHaveBeenCalled())
    expect(phonesMock.create).toHaveBeenCalledWith({ countryCode: 'US', termsVersion: PHONE_TERMS_VERSION })
    await vi.waitFor(() => expect(wrapper!.emitted('created')).toBeTruthy())
    expect(wrapper.emitted('created')![0]![0]).toMatchObject({ id: 'p-1', countryCode: 'US', countryName: 'United States' })
  })

  it('turns the server\'s refusals into their own copy', async () => {
    const { PhoneApiError } = await import('~/composables/phones/usePhones')
    const cases: [string, string][] = [
      ['plan_required', 'Phones are part of Elite'],
      ['not_configured', "aren't available on this deployment"],
      ['phone_limit', 'phone limit'],
      ['insufficient_credits', 'Not enough credits']
    ]
    for (const [code, copy] of cases) {
      phonesMock.create.mockRejectedValueOnce(new PhoneApiError(402, code as never, code))
      wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
      await vi.waitFor(() => expect(wrapper!.findAll('option').length).toBeGreaterThanOrEqual(2))
      await button(wrapper, 'Continue').trigger('click')
      await wrapper.find('input[type="checkbox"]').setValue(true)
      await button(wrapper, 'Create phone').trigger('click')
      await vi.waitFor(() => expect(wrapper!.text()).toContain(copy))
      expect(wrapper.emitted('created')).toBeFalsy()
      wrapper.unmount()
      wrapper = null
    }
  })
})
