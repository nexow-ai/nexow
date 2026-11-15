// @vitest-environment nuxt
//
// The "Add a phone" form inside the empty hero: what each plan is shown, the
// number-or-device choice, that the terms gate the create, and what the server's
// refusals turn into.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PhoneCreateForm from '~/components/phones/PhoneCreateForm.vue'
import { setPremiumTier } from '~/billing/entitlements'
import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn(), openPlansSection: vi.fn() }))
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
  numbersAvailable: true,
  countries: [
    { cc: 'US', type: 'local', monthlyCents: 115, monthlyCredits: 76667, available: true, instant: true, reason: null },
    { cc: 'GB', type: 'mobile', monthlyCents: 150, monthlyCredits: 100000, available: false, instant: false, reason: 'bundle_pending' }
  ]
}

let wrapper: VueWrapper | null = null

function button(w: VueWrapper, label: string) {
  const btn = w.findAll('button').find((b) => b.text().trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn
}

/** Past the first step with "Phone with a number" chosen, at the country list. */
async function toCountryStep(w: VueWrapper) {
  await vi.waitFor(() => expect(button(w, 'Continue').attributes('disabled')).toBeUndefined())
  await w.find('[data-phone-kind="number"]').trigger('click')
  await button(w, 'Continue').trigger('click')
  await vi.waitFor(() => expect(w.findAll('[data-phone-country]').length).toBeGreaterThanOrEqual(2))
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

  it('opens on the choice between a phone with a number and the Android device alone', async () => {
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(button(wrapper!, 'Continue').attributes('disabled')).toBeUndefined())
    const number = wrapper.find('[data-phone-kind="number"]')
    const device = wrapper.find('[data-phone-kind="device"]')
    expect(number.text()).toContain('Phone with a number')
    expect(number.text()).toContain('From $1.15/month')
    expect(number.attributes('aria-checked')).toBe('true')
    expect(device.text()).toContain('Android device only')
    expect(device.text()).toContain('no monthly rent')
    expect(wrapper.find('select').exists()).toBe(false)
  })

  it('lists the countries with type, monthly price and paperwork state, open ones first', async () => {
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await toCountryStep(wrapper)
    const cards = wrapper.findAll('[data-phone-country]')
    expect(cards.map((c) => c.attributes('data-phone-country'))).toEqual(['US:local', 'GB:mobile'])
    const [us, gb] = cards
    expect(us!.text()).toContain('United States')
    expect(us!.text()).toContain('Local number')
    expect(us!.text()).toContain('$1.15/month')
    expect(us!.text()).toContain('Instant')
    expect(us!.attributes('disabled')).toBeUndefined()
    expect(us!.attributes('aria-checked')).toBe('true')
    expect(gb!.text()).toContain('Awaiting approval')
    expect(gb!.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('4,000 credits per minute')
    expect(wrapper.text()).toContain('virtual numbers')
  })

  it('still launches the Android device when the countries cannot be loaded', async () => {
    phonesMock.countries.mockReset().mockRejectedValue(new Error('down'))
    phonesMock.create.mockResolvedValue({ id: 'p-3', country_code: null })
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(button(wrapper!, 'Continue').attributes('disabled')).toBeUndefined())
    expect(wrapper.find('[data-phone-kind="device"]').attributes('aria-checked')).toBe('true')
    await button(wrapper, 'Continue').trigger('click')
    await wrapper.find('input[type="checkbox"]').setValue(true)
    await button(wrapper, 'Launch device').trigger('click')
    await vi.waitFor(() => expect(phonesMock.create).toHaveBeenCalledWith({ withNumber: false, termsVersion: PHONE_TERMS_VERSION }))
  })

  it('gates Create on the terms checkbox and posts the country + terms version', async () => {
    phonesMock.create.mockResolvedValue({ id: 'p-1', country_code: 'US' })
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await toCountryStep(wrapper)
    await button(wrapper, 'Continue').trigger('click')
    expect(wrapper.text()).toContain('Phone terms')
    const create = button(wrapper, 'Create phone')
    expect(create.attributes('disabled')).toBeDefined()
    await wrapper.find('input[type="checkbox"]').setValue(true)
    expect(button(wrapper, 'Create phone').attributes('disabled')).toBeUndefined()
    await button(wrapper, 'Create phone').trigger('click')
    await vi.waitFor(() => expect(phonesMock.create).toHaveBeenCalled())
    expect(phonesMock.create).toHaveBeenCalledWith({ withNumber: true, countryCode: 'US', numberType: 'local', termsVersion: PHONE_TERMS_VERSION })
    await vi.waitFor(() => expect(wrapper!.emitted('created')).toBeTruthy())
    expect(wrapper.emitted('created')![0]![0]).toMatchObject({ id: 'p-1', withNumber: true, countryCode: 'US', countryName: 'United States' })
  })

  it('launches the Android device alone: no country step, no number', async () => {
    phonesMock.create.mockResolvedValue({ id: 'p-2', country_code: null })
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(button(wrapper!, 'Continue').attributes('disabled')).toBeUndefined())
    await wrapper.find('[data-phone-kind="device"]').trigger('click')
    expect(wrapper.find('[data-phone-kind="device"]').attributes('aria-checked')).toBe('true')
    await button(wrapper, 'Continue').trigger('click')
    // Straight to the terms — the country list never shows.
    expect(wrapper.text()).toContain('Phone terms')
    expect(wrapper.find('select').exists()).toBe(false)
    await wrapper.find('input[type="checkbox"]').setValue(true)
    await button(wrapper, 'Launch device').trigger('click')
    await vi.waitFor(() => expect(phonesMock.create).toHaveBeenCalled())
    expect(phonesMock.create).toHaveBeenCalledWith({ withNumber: false, termsVersion: PHONE_TERMS_VERSION })
    await vi.waitFor(() => expect(wrapper!.emitted('created')).toBeTruthy())
    expect(wrapper.emitted('created')![0]![0]).toEqual({ id: 'p-2', withNumber: false, countryCode: null, countryName: null })
  })

  it('Back from the device-only terms returns to the choice', async () => {
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(button(wrapper!, 'Continue').attributes('disabled')).toBeUndefined())
    await wrapper.find('[data-phone-kind="device"]').trigger('click')
    await button(wrapper, 'Continue').trigger('click')
    await button(wrapper, 'Back').trigger('click')
    expect(wrapper.find('[data-phone-kind="device"]').exists()).toBe(true)
  })

  it('offers only the device when the deployment sells no numbers', async () => {
    phonesMock.countries.mockReset().mockResolvedValue({ ...COUNTRIES, numbersAvailable: false, countries: [] })
    wrapper = await mountSuspended(PhoneCreateForm, { props: { widgetId: 'w1' } })
    await vi.waitFor(() => expect(button(wrapper!, 'Continue').attributes('disabled')).toBeUndefined())
    const number = wrapper.find('[data-phone-kind="number"]')
    expect(number.attributes('disabled')).toBeDefined()
    expect(number.text()).toContain("Numbers aren't available on this deployment yet")
    expect(wrapper.find('[data-phone-kind="device"]').attributes('aria-checked')).toBe('true')
    await button(wrapper, 'Continue').trigger('click')
    expect(wrapper.text()).toContain('Phone terms')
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
      await toCountryStep(wrapper)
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
