// @vitest-environment nuxt
//
// The Phone element's body (PhoneEmbed): one view per phone state, the player
// mounted only when the phone is online and this mount holds the stream, and
// inbound SMS injected into the device exactly once.
//
// The store is faked at its module seam (a reactive row map + inbox); the player
// bundle is replaced through usePhonePlayer's test hook, so no WebRTC and no
// network. useInViewport is left real: happy-dom has no IntersectionObserver, and
// the composable answers "on screen" there.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import PhoneEmbed from '~/components/phones/PhoneEmbed.vue'
import { __resetPhonePlayerRegistry, __setPlayerFactory } from '~/composables/phones/usePhonePlayer'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))
vi.mock('~/composables/ui-chrome/useAccount', () => ({ useAccount: () => account }))

vi.mock('~/composables/phones/usePhones', async (importOriginal) => {
  const { reactive, ref } = await import('vue')
  const original = await importOriginal<typeof import('~/composables/phones/usePhones')>()
  const rows = reactive<Record<string, any>>({})
  const boxes = new Map<string, ReturnType<typeof ref<any[]>>>()
  const calls = reactive({ power: [] as [string, boolean][], ack: [] as string[], sync: 0, retry: 0, heartbeat: 0 })
  const api = {
    get: (id: string) => rows[id],
    ensure: async (id: string) => rows[id] ?? null,
    messages: (id: string) => {
      let box = boxes.get(id)
      if (!box) {
        box = ref<any[]>([])
        boxes.set(id, box)
      }
      return box
    },
    loadMessages: async () => {},
    countries: async () => ({ minuteCredits: 4000, minuteCents: 6, termsVersion: '2026-10', countries: [] }),
    session: async () => ({ webrtcUrl: 'wss://stream.test/inst1', accessToken: 'tok', expiresAt: null }),
    heartbeat: async () => { calls.heartbeat++ },
    power: async (id: string, on: boolean) => { calls.power.push([id, on]); return rows[id] },
    sync: async (id: string) => { calls.sync++; return rows[id] ?? null },
    retry: async (id: string) => { calls.retry++; return rows[id] ?? null },
    ackMessage: async (_id: string, mid: string) => {
      calls.ack.push(mid)
      const box = boxes.get(_id)
      if (box?.value) box.value = box.value.map((m: any) => (m.id === mid ? { ...m, delivered_to_device_at: 'now' } : m))
    }
  }
  return { ...original, usePhones: () => api, __fake: { rows, boxes, calls } }
})

type Fake = {
  rows: Record<string, any>
  boxes: Map<string, { value: any[] }>
  calls: { power: [string, boolean][]; ack: string[]; sync: number; retry: number; heartbeat: number }
}
let fake: Fake

const player = vi.hoisted(() => ({
  setups: [] as { url: string; options: Record<string, unknown> }[],
  sent: [] as { channel: string; messages: string[] }[],
  disconnects: 0
}))

class FakeFactory {
  setupRenderer(_el: HTMLDivElement, url: string, options: Record<string, unknown>) {
    player.setups.push({ url, options })
    return {
      VM_communication: {
        sendData: (d: { channel: string; messages: string[] }) => { player.sent.push(d) },
        addEventListener: () => {},
        disconnect: () => { player.disconnects++ }
      },
      media: { mute() {}, unmute() {} },
      utils: { getRegisteredFunctions: () => [] },
      keyMapping: undefined
    }
  }
}

const PHONE = '11111111-1111-4111-8111-111111111111'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: PHONE,
    status: 'ready',
    phase: null,
    power: 'off',
    label: null,
    country_code: 'US',
    number_type: 'local',
    phone_number: '+15550001111',
    instance_state: null,
    online_since: null,
    last_seen_at: null,
    billed_until: null,
    rent_paid_until: '2027-01-01T00:00:00.000Z',
    pause_reason: null,
    error: null,
    created_at: '2026-10-19T00:00:00.000Z',
    updated_at: '2026-10-19T00:00:00.000Z',
    ...overrides
  }
}

let wrapper: VueWrapper | null = null

async function mount(overrides: Record<string, unknown> = {}) {
  fake.rows[PHONE] = row(overrides)
  wrapper = await mountSuspended(PhoneEmbed, { props: { phoneId: PHONE, widgetId: 'w1' } })
  return wrapper
}

function button(w: VueWrapper, label: string) {
  const btn = w.findAll('button').find((b) => b.text().trim() === label || b.attributes('aria-label') === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn
}

describe('PhoneEmbed', () => {
  beforeEach(async () => {
    fake = ((await import('~/composables/phones/usePhones')) as unknown as { __fake: Fake }).__fake
    for (const k of Object.keys(fake.rows)) delete fake.rows[k]
    fake.boxes.clear()
    fake.calls.power = []
    fake.calls.ack = []
    fake.calls.sync = 0
    fake.calls.retry = 0
    fake.calls.heartbeat = 0
    player.setups = []
    player.sent = []
    player.disconnects = 0
    __resetPhonePlayerRegistry()
    __setPlayerFactory(FakeFactory as never)
    account.openAccountTab.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    __setPlayerFactory(null)
  })

  it('shows the number and a Power on button while off, and powers on', async () => {
    const w = await mount()
    await vi.waitFor(() => expect(w.text()).toContain('+15550001111'))
    expect(w.text()).toContain('credits/min')
    await button(w, 'Power on').trigger('click')
    await vi.waitFor(() => expect(fake.calls.power).toEqual([[PHONE, true]]))
    expect(player.setups).toEqual([])
  })

  it('calls a phone without a number what it is, and still powers it on', async () => {
    const w = await mount({ country_code: null, number_type: null, phone_number: null, rent_paid_until: null })
    await vi.waitFor(() => expect(w.text()).toContain('Android device'))
    expect(w.text()).not.toContain('Number pending')
    await button(w, 'Power on').trigger('click')
    await vi.waitFor(() => expect(fake.calls.power).toEqual([[PHONE, true]]))
  })

  it('sets a device-only phone up without a number step', async () => {
    const w = await mount({ status: 'provisioning', phase: 'image', country_code: null, number_type: null, phone_number: null, rent_paid_until: null })
    await vi.waitFor(() => expect(w.text()).toContain('Setting up your Android device'))
    expect(w.text()).toContain('Preparing the device image')
    expect(w.text()).not.toContain('Reserving a number')
  })

  it('walks the provisioning steps from the row\'s phase', async () => {
    const w = await mount({ status: 'provisioning', phase: 'image_wait', phone_number: null })
    await vi.waitFor(() => expect(w.text()).toContain('Setting up your phone'))
    expect(w.text()).toContain('Preparing the device image')
    expect(player.setups).toEqual([])
  })

  it('offers Retry on an error, with the error translated', async () => {
    const w = await mount({ status: 'error', error: 'no_numbers' })
    await vi.waitFor(() => expect(w.text()).toContain('No numbers are available'))
    await button(w, 'Retry').trigger('click')
    await vi.waitFor(() => expect(fake.calls.retry).toBe(1))
  })

  it('explains a credits pause and offers a top-up', async () => {
    const w = await mount({ pause_reason: 'credits' })
    await vi.waitFor(() => expect(w.text()).toContain('out of credits'))
    await button(w, 'Top up').trigger('click')
    expect(account.openAccountTab).toHaveBeenCalledWith('plans')
  })

  it('mounts the player once the phone is online, with every toolbar plugin off, and powers off from the chip', async () => {
    const w = await mount({ status: 'online', power: 'on', online_since: '2026-10-19T00:00:00.000Z' })
    await vi.waitFor(() => expect(player.setups).toHaveLength(1))
    expect(player.setups[0]!.url).toBe('wss://stream.test/inst1')
    expect(player.setups[0]!.options).toMatchObject({ token: 'tok', displayToolbar: false, phone: false, baseband: false, touch: true, keyboard: true })
    await vi.waitFor(() => expect(fake.calls.heartbeat).toBeGreaterThan(0))
    window.dispatchEvent(new CustomEvent('successConnection'))
    await button(w, 'Power off').trigger('click')
    await vi.waitFor(() => expect(fake.calls.power).toEqual([[PHONE, false]]))
  })

  it('injects an undelivered SMS into the device exactly once and acks it', async () => {
    await mount({ status: 'online', power: 'on', online_since: '2026-10-19T00:00:00.000Z' })
    await vi.waitFor(() => expect(player.setups).toHaveLength(1))
    const box = fake.boxes.get(PHONE)!
    box.value = [{ id: 'm1', phone_id: PHONE, from_number: '+15550009999', body: 'code 123456\nthanks', delivered_to_device_at: null, created_at: '2026-10-19T00:00:01.000Z' }]
    // Nothing until the stream is up.
    await new Promise((r) => setTimeout(r, 10))
    expect(player.sent).toEqual([])
    window.dispatchEvent(new CustomEvent('successConnection'))
    await vi.waitFor(() => expect(player.sent).toHaveLength(1))
    expect(player.sent[0]).toEqual({ channel: 'baseband', messages: ['sms send +15550009999 code 123456 thanks'] })
    await vi.waitFor(() => expect(fake.calls.ack).toEqual(['m1']))
    // A re-render with the same (now delivered) row must not inject again.
    box.value = [...box.value]
    await new Promise((r) => setTimeout(r, 10))
    expect(player.sent).toHaveLength(1)
  })

  it('yields to another mount that already holds the stream, and can take it over', async () => {
    fake.rows[PHONE] = row({ status: 'online', power: 'on', online_since: '2026-10-19T00:00:00.000Z' })
    const first = await mountSuspended(PhoneEmbed, { props: { phoneId: PHONE, widgetId: 'w1' } })
    await vi.waitFor(() => expect(player.setups).toHaveLength(1))
    const second = await mountSuspended(PhoneEmbed, { props: { phoneId: PHONE, widgetId: 'w2' } })
    await vi.waitFor(() => expect(second.text()).toContain('Streaming in another view'))
    expect(player.setups).toHaveLength(1)
    await button(second, 'Stream here').trigger('click')
    await vi.waitFor(() => expect(player.setups).toHaveLength(2))
    await vi.waitFor(() => expect(first.text()).toContain('Streaming in another view'))
    first.unmount()
    second.unmount()
  })

  it('disconnects the player on unmount without touching power', async () => {
    const w = await mount({ status: 'online', power: 'on', online_since: '2026-10-19T00:00:00.000Z' })
    await vi.waitFor(() => expect(player.setups).toHaveLength(1))
    w.unmount()
    wrapper = null
    expect(player.disconnects).toBe(1)
    expect(fake.calls.power).toEqual([])
  })

  it('picks the phone up when its row arrives after mounting', async () => {
    wrapper = await mountSuspended(PhoneEmbed, { props: { phoneId: PHONE, widgetId: 'w1' } })
    await vi.waitFor(() => expect(wrapper!.text()).toContain('no longer exists'))
    fake.rows[PHONE] = row()
    await vi.waitFor(() => expect(wrapper!.text()).toContain('+15550001111'))
  })

  it('says so when the phone no longer exists', async () => {
    wrapper = await mountSuspended(PhoneEmbed, { props: { phoneId: PHONE, widgetId: 'w1' } })
    await vi.waitFor(() => expect(wrapper!.text()).toContain('no longer exists'))
  })
})
