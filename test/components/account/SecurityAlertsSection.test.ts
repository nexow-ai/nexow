// Security alerts + the activity log — the Supporter control.
//
// The gate is real, not decorative: the server refuses to WRITE a row for an
// account that isn't entitled. Two consequences shape this component:
//
//   * TURNING IT ON IS WHERE THE LOG BEGINS. "Nothing recorded yet" would
//     otherwise read as "nothing has ever happened", so the empty state has to
//     say that earlier activity was never stored at all.
//   * A LAPSED PLAN LEAVES THE TOGGLE ON BUT THE GUARD OFF. Showing a live switch
//     for a recorder that is not running is the one genuinely misleading state,
//     so it is called out rather than rendered as normal.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SecurityAlertsSection from '~/components/account/SecurityAlertsSection.vue'
import type { SecurityEventRecord } from '~/utils/security/securityContract'

interface AlertState {
  policy: Ref<{ alertsEnabled: boolean }>
  events: Ref<SecurityEventRecord[]>
  serverTier: Ref<string>
  entitled: boolean
  savePolicy: ReturnType<typeof vi.fn>
  load: ReturnType<typeof vi.fn>
  promptUpgrade: ReturnType<typeof vi.fn>
}

const { state, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  state: {
    entitled: true,
    savePolicy: vi.fn(async () => ({ error: null })),
    load: vi.fn(async () => {}),
    promptUpgrade: vi.fn()
  } as unknown as AlertState
}))
state.policy = ref({ alertsEnabled: true })
state.events = ref<SecurityEventRecord[]>([])
state.serverTier = ref('supporter')

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
mockNuxtImport('useSecurityCenter', () => () => ({
  policy: state.policy,
  events: state.events,
  serverTier: state.serverTier,
  savePolicy: state.savePolicy,
  load: state.load
}))
mockNuxtImport('usePremiumUi', () => () => ({
  has: () => state.entitled,
  promptUpgrade: state.promptUpgrade
}))

function event(over: Partial<SecurityEventRecord> = {}): SecurityEventRecord {
  return {
    id: `e${Math.random()}`,
    kind: 'new_device',
    severity: 'warning',
    occurredAt: '2026-08-01T10:00:00.000Z',
    subject: 'Chrome · macOS',
    city: null,
    country: null,
    countryCode: null,
    ip: null,
    ...over
  } as SecurityEventRecord
}

beforeEach(() => {
  state.policy.value = { alertsEnabled: true }
  state.events.value = []
  state.serverTier.value = 'supporter'
  state.entitled = true
  vi.clearAllMocks()
  state.savePolicy.mockResolvedValue({ error: null })
})

const mount = () =>
  mountSuspended(SecurityAlertsSection, {
    global: { stubs: { ThemesTierGate: { template: '<div><slot /></div>' } } }
  })

const toggle = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'USwitch' })
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('li')

describe('SecurityAlertsSection', () => {
  it('says what gets recorded before asking anyone to switch it on', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('a browser you have never used')
    expect(wrapper.text()).toContain('suddenly in another country')
  })

  describe('the entitlement gate', () => {
    // The server will not write rows for a free account, so the switch cannot
    // do anything — send them to the plans instead of failing silently.
    it('routes an unentitled click to the plans rather than saving', async () => {
      state.entitled = false
      state.policy.value = { alertsEnabled: false }
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', true)
      await wrapper.vm.$nextTick()

      expect(state.promptUpgrade).toHaveBeenCalled()
      expect(state.savePolicy).not.toHaveBeenCalled()
    })

    it('locks the switch for an unentitled account', async () => {
      state.entitled = false
      const wrapper = await mount()

      expect(toggle(wrapper).props('disabled')).toBe(true)
    })
  })

  describe('toggling', () => {
    it('saves the new setting', async () => {
      state.policy.value = { alertsEnabled: false }
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', true)
      await vi.waitFor(() => expect(state.savePolicy).toHaveBeenCalledWith({ alertsEnabled: true }))
    })

    // Switching on starts the recorder; the log has to be fetched or the panel
    // shows an empty list until something else refreshes it.
    it('loads the log after switching on', async () => {
      state.policy.value = { alertsEnabled: false }
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', true)
      await vi.waitFor(() => expect(state.load).toHaveBeenCalled())
    })

    it('does not refetch when switching off', async () => {
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', false)
      await vi.waitFor(() => expect(state.savePolicy).toHaveBeenCalled())
      expect(state.load).not.toHaveBeenCalled()
    })

    it('reports a failed save with the reason', async () => {
      state.savePolicy.mockResolvedValueOnce({ error: 'rls denied' })
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', false)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        level: 'error',
        description: 'rls denied'
      })))
    })

    // Two saves racing would leave the switch showing whichever landed last.
    it('ignores a second toggle while one is in flight', async () => {
      let release!: (v: { error: null }) => void
      state.savePolicy.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      const wrapper = await mount()

      toggle(wrapper).vm.$emit('update:modelValue', false)
      await wrapper.vm.$nextTick()
      toggle(wrapper).vm.$emit('update:modelValue', true)

      release({ error: null })
      await vi.waitFor(() => expect(state.savePolicy).toHaveBeenCalledTimes(1))
    })
  })

  // The client thinks it is entitled, the server disagrees. A live-looking
  // toggle over a recorder that is not running is the misleading state.
  describe('a lapsed plan', () => {
    it('says nothing is being recorded, and that the setting is kept', async () => {
      state.serverTier.value = 'free'
      const wrapper = await mount()

      expect(wrapper.text()).toContain('nothing is being recorded')
      expect(wrapper.text()).toContain('Your setting is kept')
    })

    it('stays quiet when the server agrees', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('nothing is being recorded')
    })

    it('stays quiet when alerts are off anyway', async () => {
      state.policy.value = { alertsEnabled: false }
      state.serverTier.value = 'free'
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('nothing is being recorded')
    })
  })

  describe('the log', () => {
    it('is hidden entirely while alerts are off', async () => {
      state.policy.value = { alertsEnabled: false }
      state.events.value = [event()]
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(0)
    })

    // "No events" would read as "nothing has ever happened"; the truth is that
    // nothing was ever stored.
    it('explains that the log starts at the switch, not at the account', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('The log starts from the moment you switch this on')
      expect(wrapper.text()).toContain('earlier activity was never stored')
    })

    it('names each event and when it happened', async () => {
      state.events.value = [event({ kind: 'new_device', occurredAt: '2026-08-01T10:00:00.000Z' })]
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(1)
      expect(rows(wrapper)[0]!.text()).toContain('2026')
    })

    // A malformed timestamp must not print "Invalid Date" in a security log.
    it('drops an unparseable timestamp rather than printing Invalid Date', async () => {
      state.events.value = [event({ occurredAt: 'not-a-date' })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).not.toContain('Invalid Date')
    })

    // "Chrome · macOS — 🇪🇸 Spain · 203.0.113.9", minus whatever is unknown.
    it('describes where an event came from, skipping what it does not know', async () => {
      state.events.value = [event({
        subject: 'Chrome · macOS',
        city: 'Madrid',
        countryCode: 'ES',
        ip: '203.0.113.9'
      })]
      const wrapper = await mount()
      const text = rows(wrapper)[0]!.text()

      expect(text).toContain('Chrome · macOS')
      expect(text).toContain('Madrid')
      expect(text).toContain('203.0.113.9')
    })

    it('renders an event with no location at all', async () => {
      state.events.value = [event({ subject: 'Chrome · macOS' })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('Chrome · macOS')
      expect(rows(wrapper)[0]!.text()).not.toContain('·  ·')
    })

    it.each([
      ['info', 'text-muted'],
      ['warning', 'text-warning'],
      ['critical', 'text-error']
    ])('colours a %s event', async (severity, expected) => {
      state.events.value = [event({ severity: severity as SecurityEventRecord['severity'] })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.find(`.${expected}`).exists()).toBe(true)
    })
  })

  describe('paging the log', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => event({ id: `e${i}` }))

    it('shows the recent handful with no expander when that is all there is', async () => {
      state.events.value = many(6)
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(6)
      expect(wrapper.findComponent({ name: 'UButton' }).exists()).toBe(false)
    })

    it('caps the list and offers the full count', async () => {
      state.events.value = many(20)
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(6)
      expect(wrapper.findComponent({ name: 'UButton' }).props('label')).toBe('Show all 20')
    })

    it('expands and collapses again', async () => {
      state.events.value = many(20)
      const wrapper = await mount()

      await wrapper.findComponent({ name: 'UButton' }).trigger('click')
      expect(rows(wrapper)).toHaveLength(20)
      expect(wrapper.findComponent({ name: 'UButton' }).props('label')).toBe('Show less')

      await wrapper.findComponent({ name: 'UButton' }).trigger('click')
      expect(rows(wrapper)).toHaveLength(6)
    })
  })
})
