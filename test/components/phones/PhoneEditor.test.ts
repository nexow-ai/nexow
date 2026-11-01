// @vitest-environment nuxt
//
// The phone editor (what "Edit widget" opens for a Phone element): status and
// number, power, the inbox, and a delete that goes through a confirmation.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PhoneEditor from '~/components/phones/PhoneEditor.vue'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))
vi.mock('~/composables/ui-chrome/useAccount', () => ({ useAccount: () => account }))

vi.mock('~/composables/account/useCredits', async (importOriginal) => {
  const { computed } = await import('vue')
  const original = await importOriginal<typeof import('~/composables/account/useCredits')>()
  return { ...original, useCredits: () => ({ available: computed(() => 12345), load: async () => {} }) }
})

vi.mock('~/composables/phones/usePhones', async (importOriginal) => {
  const { reactive, ref } = await import('vue')
  const original = await importOriginal<typeof import('~/composables/phones/usePhones')>()
  const rows = reactive<Record<string, any>>({})
  const box = ref<any[]>([])
  const calls = reactive({ power: [] as boolean[], remove: 0, requeue: [] as string[] })
  const api = {
    get: (id: string) => rows[id],
    ensure: async (id: string) => rows[id] ?? null,
    messages: () => box,
    loadMessages: async () => {},
    power: async (_id: string, on: boolean) => { calls.power.push(on) },
    remove: async () => { calls.remove++ },
    requeueMessage: async (_id: string, mid: string) => { calls.requeue.push(mid) }
  }
  return { ...original, usePhones: () => api, __fake: { rows, box, calls } }
})

type Fake = { rows: Record<string, any>; box: { value: any[] }; calls: { power: boolean[]; remove: number; requeue: string[] } }
let fake: Fake
const PHONE = '11111111-1111-4111-8111-111111111111'
let wrapper: VueWrapper | null = null

function button(w: VueWrapper, label: string) {
  const btn = w.findAll('button').find((b) => b.text().trim() === label || b.attributes('aria-label') === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn
}

describe('PhoneEditor', () => {
  beforeEach(async () => {
    fake = ((await import('~/composables/phones/usePhones')) as unknown as { __fake: Fake }).__fake
    fake.rows[PHONE] = {
      id: PHONE,
      status: 'ready',
      power: 'off',
      country_code: 'US',
      phone_number: '+15550001111',
      online_since: null,
      rent_paid_until: '2027-01-01T00:00:00.000Z',
      error: null
    }
    fake.box.value = [
      { id: 'm1', from_number: '+15550009999', body: 'first', delivered_to_device_at: 'x', created_at: '2026-10-19T00:00:00.000Z' },
      { id: 'm2', from_number: '+15550008888', body: 'second', delivered_to_device_at: null, created_at: '2026-10-19T00:00:01.000Z' }
    ]
    fake.calls.power = []
    fake.calls.remove = 0
    fake.calls.requeue = []
    account.openAccountTab.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('shows status, number, country, the inbox and the credits', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone · United States' } })
    const text = wrapper.text()
    expect(text).toContain('+15550001111')
    expect(text).toContain('United States')
    expect(text).toContain('Off')
    expect(text).toContain('first')
    expect(text).toContain('second')
    expect(text).toContain('Delivered')
    expect(text).toContain('Pending')
    expect(text).toContain('12,345 credits available')
    expect(text).toContain('Not running')
  })

  it('powers on from the editor and only offers the valid direction', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone' } })
    expect(button(wrapper, 'Power off').attributes('disabled')).toBeDefined()
    await button(wrapper, 'Power on').trigger('click')
    await vi.waitFor(() => expect(fake.calls.power).toEqual([true]))
  })

  it('re-queues a delivered message for the device', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone' } })
    await button(wrapper, 'Re-send to device').trigger('click')
    await vi.waitFor(() => expect(fake.calls.requeue).toEqual(['m1']))
  })

  it('renames the widget from the title field', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone' } })
    const input = wrapper.find('input[type="text"]')
    await input.setValue('Work phone')
    await input.trigger('change')
    expect(wrapper.emitted('rename')?.[0]).toEqual(['Work phone'])
  })

  it('deletes only after confirmation, then tells the host', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone' } })
    await button(wrapper, 'Delete phone').trigger('click')
    expect(fake.calls.remove).toBe(0)
    const modal = wrapper.findComponent({ name: 'UiConfirmModal' })
    expect(modal.exists()).toBe(true)
    modal.vm.$emit('confirm')
    await vi.waitFor(() => expect(fake.calls.remove).toBe(1))
    await vi.waitFor(() => expect(wrapper!.emitted('deleted')).toBeTruthy())
  })

  it('shows a phone without a number as the device alone: no number, no inbox, no rent', async () => {
    fake.rows[PHONE] = { ...fake.rows[PHONE], country_code: null, number_type: null, phone_number: null, rent_paid_until: null }
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Android device' } })
    const text = wrapper.text()
    expect(wrapper.find('[data-phone-device-only]').exists()).toBe(true)
    expect(text).toContain('Android device only')
    expect(wrapper.find('[data-phone-number]').exists()).toBe(false)
    expect(wrapper.find('[data-phone-inbox]').exists()).toBe(false)
    expect(text).not.toContain('Rent paid until')
    expect(text).toContain('Destroys the device and everything on it')
    expect(text).not.toContain('Releases the number')
  })

  it('goes back to the running phone', async () => {
    wrapper = await mountSuspended(PhoneEditor, { props: { widgetId: 'w1', phoneId: PHONE, widgetTitle: 'Phone' } })
    await button(wrapper, 'Show phone').trigger('click')
    expect(wrapper.emitted('close')).toBeTruthy()
  })
})
