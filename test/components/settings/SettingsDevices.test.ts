import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import SettingsDevices from '~/components/settings/SettingsDevices.vue'
import type { DeviceLoginRecord, DeviceRecord } from '~/devices/deviceContract'

// Settings → Devices answers one question — "is anything here not me?" — so the
// tests are about whether the panel makes that answerable: this device is marked
// as such and can't sign itself out, other sessions can, connected-now is distinct
// from last-seen, and a blocked address is visibly blocked.
//
// useDevices is mocked: the data layer has its own suite (test/server/devices.test.ts),
// and mounting the real one would open a realtime channel.

const MY_KEY = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'

function device(partial: Partial<DeviceRecord> & { id: string; deviceKey: string }): DeviceRecord {
  return {
    platform: 'macos',
    deviceType: 'desktop',
    osVersion: '14.5',
    browser: 'Safari',
    browserVersion: '18.2.1',
    userAgent: null,
    ip: '203.0.113.9',
    city: 'Barcelona',
    region: null,
    country: 'Spain',
    countryCode: 'ES',
    latitude: null,
    longitude: null,
    timezone: null,
    org: null,
    firstSeenAt: '2026-07-01T10:00:00.000Z',
    lastSeenAt: '2026-07-29T09:59:00.000Z',
    lastLoginAt: '2026-07-29T09:00:00.000Z',
    loginCount: 3,
    revokedAt: null,
    revokedReason: null,
    ...partial
  } as DeviceRecord
}

const MINE = device({ id: 'd-mine', deviceKey: MY_KEY })
const OTHER = device({
  id: 'd-other',
  deviceKey: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  platform: 'android',
  deviceType: 'mobile',
  browser: 'Chrome',
  browserVersion: '141.0.7390.54',
  ip: '198.51.100.7',
  city: 'Lagos',
  country: 'Nigeria',
  countryCode: 'NG'
})
const ENDED = device({
  id: 'd-ended',
  deviceKey: 'cccccccc-3333-4333-8333-cccccccccccc',
  platform: 'windows',
  browser: 'Edge',
  revokedAt: '2026-07-28T10:00:00.000Z',
  revokedReason: 'ip_blocked'
})

const LOGINS: DeviceLoginRecord[] = [
  {
    id: 'l1',
    deviceId: 'd-other',
    occurredAt: '2026-07-29T09:00:00.000Z',
    kind: 'login',
    ip: '198.51.100.7',
    city: 'Lagos',
    region: null,
    country: 'Nigeria',
    countryCode: 'NG',
    org: null
  }
]

const state = {
  devices: ref<DeviceRecord[]>([]),
  blocks: ref<{ id: string; ip: string; note: string | null; createdAt: string }[]>([]),
  online: ref<Set<string>>(new Set()),
  revoke: vi.fn(async () => true),
  revokeOthers: vi.fn(async () => true),
  remove: vi.fn(async () => true),
  block: vi.fn(async () => true),
  unblock: vi.fn(async () => true),
  load: vi.fn(async () => {})
}

mockNuxtImport('useDevices', () => () => ({
  devices: state.devices,
  activeDevices: computed(() => {
    const active = state.devices.value.filter((d) => !d.revokedAt)
    return [...active].sort((a) => (a.deviceKey === MY_KEY ? -1 : 1))
  }),
  revokedDevices: computed(() => state.devices.value.filter((d) => d.revokedAt)),
  thisDevice: computed(() => state.devices.value.find((d) => d.deviceKey === MY_KEY) ?? null),
  logins: ref(LOGINS),
  blocks: state.blocks,
  onlineKeys: state.online,
  loading: ref(false),
  loaded: ref(true),
  error: ref<string | null>(null),
  myKey: computed(() => MY_KEY),
  isOnline: (d: DeviceRecord) => !d.revokedAt && state.online.value.has(d.deviceKey),
  loginsFor: (id: string) => LOGINS.filter((l) => l.deviceId === id),
  load: state.load,
  reloadLogins: vi.fn(),
  revoke: state.revoke,
  revokeOthers: state.revokeOthers,
  remove: state.remove,
  block: state.block,
  unblock: state.unblock,
  startLive: vi.fn(),
  stopLive: vi.fn(),
  reset: vi.fn()
}))

const stubs = { UiConfirmModal: true }

beforeEach(() => {
  state.devices.value = [MINE, OTHER, ENDED]
  state.blocks.value = []
  state.online.value = new Set([MY_KEY])
  vi.clearAllMocks()
})

describe('SettingsDevices', () => {
  it('names each device by browser and OS', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('Safari 18 · macOS 14.5')
    expect(wrapper.text()).toContain('Chrome 141 · Android')
  })

  it('separates this device from the other sessions', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('This device')
    expect(wrapper.text()).toContain('Other devices')
    expect(wrapper.text()).toContain('This one')
  })

  it('shows where each session connects from', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    // The unfamiliar row is the whole point of the panel.
    expect(wrapper.text()).toContain('198.51.100.7')
    expect(wrapper.text()).toContain('Lagos, Nigeria')
  })

  it('distinguishes connected-now from last-seen', async () => {
    state.online.value = new Set([MY_KEY])
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('Connected now')
    // The offline one falls back to its durable timestamp instead.
    expect(wrapper.text()).toMatch(/Seen /)
  })

  it('offers no sign-out control for the device you are using', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    const signOutButtons = wrapper.findAll('button[aria-label="Sign out"]')
    // One per OTHER active device — never for this one.
    expect(signOutButtons).toHaveLength(1)
  })

  it('signs another device out through the composable', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    const row = wrapper.findAllComponents({ name: 'SettingsDeviceRow' }).find((r) => r.props('device').id === 'd-other')
    row?.vm.$emit('revoke')
    await wrapper.vm.$nextTick()
    expect(state.revoke).toHaveBeenCalledWith('d-other')
  })

  it('lists ended sessions separately and says why', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('Signed out')
    expect(wrapper.text()).toContain('Blocked')
  })

  it('prefills the block field from a device row', async () => {
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    const row = wrapper.findAllComponents({ name: 'SettingsDeviceRow' }).find((r) => r.props('device').id === 'd-other')
    row?.vm.$emit('block')
    await wrapper.vm.$nextTick()
    const input = wrapper.findAll('input').find((i) => (i.element as HTMLInputElement).value === '198.51.100.7')
    expect(input).toBeTruthy()
  })

  it('renders the deny list with an unblock control', async () => {
    state.blocks.value = [{ id: 'b1', ip: '198.51.100.0/24', note: 'café wifi', createdAt: '2026-07-29' }]
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('198.51.100.0/24')
    expect(wrapper.text()).toContain('café wifi')
    await wrapper.find('button[aria-label="Unblock"]').trigger('click')
    expect(state.unblock).toHaveBeenCalledWith('b1')
  })

  it('says so plainly when nothing else is signed in', async () => {
    state.devices.value = [MINE]
    const wrapper = await mountSuspended(SettingsDevices, { global: { stubs } })
    expect(wrapper.text()).toContain('No other devices are signed in.')
    expect(wrapper.find('button[aria-label="Sign out"]').exists()).toBe(false)
  })
})
