// The account's device ledger. Two consumers share ONE module-level copy — the
// Devices tab and the boot plugin that checks this device in — so the realtime
// patch that revokes a device is also how that device learns it was signed out.
// The rules worth pinning: this browser sorts to the top of its own list, a green
// dot means PRESENT (not "recently seen"), and a revoked device is never online.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useDevices } from '~/composables/settings/useDevices'
import type { DeviceLoginRecord, DeviceRecord, DevicesResponse } from '~/devices/deviceContract'

const { deviceKey, onWake } = vi.hoisted(() => ({
  deviceKey: vi.fn<() => string | null>(() => 'this-device'),
  onWake: vi.fn<(cb: () => void) => () => void>(() => vi.fn())
}))
vi.mock('~/devices/deviceIdentity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/devices/deviceIdentity')>()),
  deviceKey
}))
vi.mock('~/sync/wake', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/wake')>()),
  onWake
}))

type Handler = (payload: Record<string, unknown>) => void

interface FakeChannel {
  topic: string
  config: unknown
  tables: Record<string, Handler>
  presence: Handler[]
  statusCb: ((s: string) => void) | null
  presenceRows: Record<string, Array<{ deviceKey?: string }>>
  tracked: unknown[]
  on: (type: string, opts: Record<string, unknown>, cb: Handler) => FakeChannel
  subscribe: (cb: (s: string) => void) => FakeChannel
  presenceState: <T>() => Record<string, T[]>
  track: (meta: unknown) => Promise<string>
}

const state = {
  channels: [] as FakeChannel[],
  removed: [] as string[],
  signedOutScopes: [] as string[]
}

function makeChannel(topic: string, config: unknown): FakeChannel {
  const ch: FakeChannel = {
    topic,
    config,
    tables: {},
    presence: [],
    statusCb: null,
    presenceRows: {},
    tracked: [],
    on(type, opts, cb) {
      if (type === 'postgres_changes') ch.tables[String(opts.table)] = cb
      else ch.presence.push(cb)
      return ch
    },
    // Stored, not invoked: the real client calls back asynchronously, and
    // startLive only assigns `channel` once the whole builder chain returns —
    // a synchronous SUBSCRIBED would land while it is still null.
    subscribe(cb) {
      ch.statusCb = cb
      return ch
    },
    presenceState<T>() {
      return ch.presenceRows as unknown as Record<string, T[]>
    },
    track(meta) {
      ch.tracked.push(meta)
      return Promise.resolve('ok')
    }
  }
  return ch
}

const inertChannel = { on: () => inertChannel, subscribe: () => inertChannel }

const client = {
  channel: vi.fn((topic: string, config?: unknown) => {
    if (!topic.startsWith('devices-rows:') && !topic.startsWith('devices-presence:')) return inertChannel
    const ch = makeChannel(topic, config)
    state.channels.push(ch)
    return ch
  }),
  removeChannel: vi.fn((ch: FakeChannel) => {
    state.removed.push(ch.topic)
    return Promise.resolve('ok')
  }),
  from: vi.fn(() => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => Promise.resolve({ data: [], error: null }),
      limit: () => Promise.resolve({ data: [], error: null }),
      gte: () => Promise.resolve({ data: [], count: 0, error: null })
    }
    return chain
  }),
  auth: {
    signOut: vi.fn(async (opts?: { scope?: string }) => {
      state.signedOutScopes.push(opts?.scope ?? 'global')
      return { error: null }
    })
  }
}

const auth = { userId: ref<string | null>('u1'), isAuthenticated: ref(true) }

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => auth)

const fetchMock = vi.fn(async (_url: string, _opts?: unknown): Promise<unknown> => ({}))
vi.stubGlobal('$fetch', fetchMock)

/** Row patches ride a unique-per-join topic; presence is the stable shared one. */
const rows = () => state.channels.find((c) => c.topic.startsWith('devices-rows:'))!
const presence = () => state.channels.find((c) => c.topic.startsWith('devices-presence:'))!

function device(over: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: 'd1',
    deviceKey: 'other-device',
    platform: 'macos',
    deviceType: 'desktop',
    osVersion: null,
    browser: 'Chrome',
    browserVersion: null,
    userAgent: null,
    ip: '1.2.3.4',
    city: null,
    region: null,
    country: null,
    countryCode: null,
    latitude: null,
    longitude: null,
    timezone: null,
    org: null,
    firstSeenAt: '2026-07-01T00:00:00.000Z',
    lastSeenAt: '2026-08-01T10:00:00.000Z',
    lastLoginAt: '2026-08-01T09:00:00.000Z',
    loginCount: 1,
    revokedAt: null,
    revokedReason: null,
    ...over
  }
}

function response(over: Partial<DevicesResponse> = {}): DevicesResponse {
  return { devices: [], logins: [], blocks: [], ...over }
}

function login(over: Partial<DeviceLoginRecord> = {}): DeviceLoginRecord {
  return {
    id: 'l1',
    deviceId: 'd1',
    occurredAt: '2026-08-01T09:00:00.000Z',
    kind: 'login',
    ip: '1.2.3.4',
    city: null,
    region: null,
    country: null,
    countryCode: null,
    org: null,
    ...over
  }
}

/** The row shape realtime delivers (snake_case, straight off the table). */
function deviceRow(over: Record<string, unknown> = {}) {
  return {
    id: 'd9',
    device_key: 'realtime-device',
    platform: 'linux',
    device_type: 'desktop',
    os_version: null,
    browser: 'Firefox',
    browser_version: null,
    user_agent: null,
    last_ip: '9.9.9.9',
    last_city: null,
    last_region: null,
    last_country: null,
    last_country_code: null,
    last_latitude: null,
    last_longitude: null,
    last_timezone: null,
    last_org: null,
    first_seen_at: '2026-07-01T00:00:00.000Z',
    last_seen_at: '2026-08-01T12:00:00.000Z',
    last_login_at: null,
    login_count: 2,
    revoked_at: null,
    revoked_reason: null,
    ...over
  }
}

describe('useDevices', () => {
  beforeEach(() => {
    useDevices().reset()
    state.channels = []
    state.removed = []
    state.signedOutScopes = []
    auth.userId.value = 'u1'
    deviceKey.mockReturnValue('this-device')
    vi.clearAllMocks()
    fetchMock.mockResolvedValue(response())
  })

  describe('loading', () => {
    it('loads devices, logins and blocks, newest activity first', async () => {
      fetchMock.mockResolvedValue(response({
        devices: [
          device({ id: 'old', lastSeenAt: '2026-08-01T08:00:00.000Z' }),
          device({ id: 'new', lastSeenAt: '2026-08-01T20:00:00.000Z' })
        ],
        logins: [login({ id: 'l1', deviceId: 'old' })],
        blocks: [{ id: 'b1', ip: '5.5.5.5', note: null, createdAt: '2026-08-01T00:00:00.000Z' }]
      }))
      const d = useDevices()

      await d.load()

      expect(d.devices.value.map(x => x.id)).toEqual(['new', 'old'])
      expect(d.logins.value).toHaveLength(1)
      expect(d.blocks.value).toHaveLength(1)
      expect(d.loaded.value).toBe(true)
      expect(d.loading.value).toBe(false)
    })

    it('does nothing while signed out', async () => {
      auth.userId.value = null
      await useDevices().load()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    // `loaded` is what tells the panel "no devices" from "not fetched yet", so a
    // failed load must not claim to be loaded.
    it('surfaces the server’s message and stays unloaded on failure', async () => {
      fetchMock.mockRejectedValue({ data: { statusMessage: 'Too many requests' } })
      const d = useDevices()

      await d.load()

      expect(d.error.value).toBe('Too many requests')
      expect(d.loaded.value).toBe(false)
      expect(d.loading.value).toBe(false)
    })

    it('falls back through the error shapes', async () => {
      const d = useDevices()
      for (const [thrown, expected] of [
        [{ statusMessage: 'sm' }, 'sm'],
        [{ data: { message: 'dm' } }, 'dm'],
        [{ message: 'm' }, 'm'],
        [{}, 'Something went wrong']
      ] as const) {
        fetchMock.mockRejectedValueOnce(thrown)
        await d.load()
        expect(d.error.value).toBe(expected)
      }
    })

    it('reloads only the history without disturbing the device list', async () => {
      const d = useDevices()
      fetchMock.mockResolvedValue(response({ devices: [device()], logins: [] }))
      await d.load()

      fetchMock.mockResolvedValue(response({ devices: [], logins: [login({ id: 'l2', deviceId: 'd1' })] }))
      await d.reloadLogins()

      expect(d.logins.value).toHaveLength(1)
      expect(d.devices.value).toHaveLength(1)
    })

    // The list on screen is still valid; a failed history refresh is not worth
    // an error banner.
    it('swallows a failed history refresh', async () => {
      const d = useDevices()
      fetchMock.mockRejectedValue(new Error('offline'))

      await expect(d.reloadLogins()).resolves.toBeUndefined()
      expect(d.error.value).toBeNull()
    })
  })

  describe('views', () => {
    it('puts this browser first and hides revoked devices from the active list', async () => {
      fetchMock.mockResolvedValue(response({
        devices: [
          device({ id: 'newest', lastSeenAt: '2026-08-01T23:00:00.000Z' }),
          device({ id: 'mine', deviceKey: 'this-device', lastSeenAt: '2026-07-01T00:00:00.000Z' }),
          device({ id: 'gone', revokedAt: '2026-08-01T00:00:00.000Z' })
        ]
      }))
      const d = useDevices()

      await d.load()

      expect(d.activeDevices.value.map(x => x.id)).toEqual(['mine', 'newest'])
      expect(d.revokedDevices.value.map(x => x.id)).toEqual(['gone'])
      expect(d.thisDevice.value?.id).toBe('mine')
    })

    it('has no this-device until this browser has checked in', async () => {
      fetchMock.mockResolvedValue(response({ devices: [device()] }))
      const d = useDevices()
      await d.load()
      expect(d.thisDevice.value).toBeNull()
    })

    it('scopes login history to one device', async () => {
      fetchMock.mockResolvedValue(response({
        logins: [login({ id: 'l1', deviceId: 'd1' }), login({ id: 'l2', deviceId: 'd2' })]
      }))
      const d = useDevices()
      await d.load()

      expect(d.loginsFor('d1').map(l => l.id)).toEqual(['l1'])
    })

    // A green dot means "connected right now" — presence, not last_seen_at.
    it('reports online only for present, unrevoked devices', () => {
      const d = useDevices()
      d.onlineKeys.value = new Set(['other-device', 'ghost'])

      expect(d.isOnline(device({ deviceKey: 'other-device' }))).toBe(true)
      expect(d.isOnline(device({ deviceKey: 'absent' }))).toBe(false)
      expect(d.isOnline(device({ deviceKey: 'ghost', revokedAt: '2026-08-01T00:00:00.000Z' }))).toBe(false)
    })
  })

  describe('actions', () => {
    it('revokes a device and marks it immediately', async () => {
      fetchMock.mockResolvedValue(response({ devices: [device({ id: 'd1' })] }))
      const d = useDevices()
      await d.load()
      fetchMock.mockResolvedValue({})

      expect(await d.revoke('d1')).toBe(true)

      expect(fetchMock).toHaveBeenLastCalledWith('/api/devices/revoke', { method: 'POST', body: { deviceId: 'd1' } })
      // Optimistic, so the row is not left looking active for the round trip.
      expect(d.devices.value[0]!.revokedAt).toBeTruthy()
      expect(d.devices.value[0]!.revokedReason).toBe('user')
      expect(d.activeDevices.value).toEqual([])
    })

    it('reports a failed revoke without touching the row', async () => {
      fetchMock.mockResolvedValue(response({ devices: [device({ id: 'd1' })] }))
      const d = useDevices()
      await d.load()
      fetchMock.mockRejectedValue({ statusMessage: 'nope' })

      expect(await d.revoke('d1')).toBe(false)
      expect(d.error.value).toBe('nope')
      expect(d.devices.value[0]!.revokedAt).toBeNull()
    })

    // Both halves, in this order: the rows are stamped FIRST, so if killing the
    // refresh tokens fails, every other device still signs itself out on its next
    // connect.
    it('signs out everywhere else: rows first, then the tokens', async () => {
      const d = useDevices()

      expect(await d.revokeOthers()).toBe(true)

      expect(fetchMock).toHaveBeenCalledWith('/api/devices/revoke', {
        method: 'POST',
        body: { all: true, keepDeviceKey: 'this-device' }
      })
      expect(state.signedOutScopes).toEqual(['others'])
    })

    it('reports a failed sign-out-everywhere', async () => {
      client.auth.signOut.mockRejectedValueOnce({ message: 'network' })
      const d = useDevices()

      expect(await d.revokeOthers()).toBe(false)
      expect(d.error.value).toBe('network')
    })

    it('removes a device and its history', async () => {
      fetchMock.mockResolvedValue(response({
        devices: [device({ id: 'd1' }), device({ id: 'd2' })],
        logins: [login({ id: 'l1', deviceId: 'd1' }), login({ id: 'l2', deviceId: 'd2' })]
      }))
      const d = useDevices()
      await d.load()
      fetchMock.mockResolvedValue({})

      expect(await d.remove('d1')).toBe(true)

      expect(fetchMock).toHaveBeenLastCalledWith('/api/devices/remove', {
        method: 'POST',
        body: { deviceId: 'd1', callerDeviceKey: 'this-device' }
      })
      expect(d.devices.value.map(x => x.id)).toEqual(['d2'])
      expect(d.logins.value.map(l => l.id)).toEqual(['l2'])
    })

    it('blocks an address, replacing any earlier entry for it', async () => {
      const d = useDevices()
      d.blocks.value = [{ id: 'old', ip: '1.2.3.4', note: 'stale', createdAt: '2026-07-01T00:00:00.000Z' }]
      fetchMock.mockResolvedValue({ block: { id: 'new', ip: '1.2.3.4', note: 'fresh', createdAt: '2026-08-01T00:00:00.000Z' } })

      expect(await d.block('1.2.3.4', 'fresh')).toBe(true)

      expect(fetchMock).toHaveBeenCalledWith('/api/devices/block', {
        method: 'POST',
        body: { ip: '1.2.3.4', note: 'fresh', callerDeviceKey: 'this-device' }
      })
      // A block can revoke devices too, so the whole ledger is re-read.
      expect(fetchMock).toHaveBeenLastCalledWith('/api/devices')
    })

    it('reports a rejected block address', async () => {
      fetchMock.mockRejectedValue({ data: { statusMessage: 'Not a valid CIDR' } })
      const d = useDevices()

      expect(await d.block('nonsense')).toBe(false)
      expect(d.error.value).toBe('Not a valid CIDR')
    })

    it('unblocks by id', async () => {
      const d = useDevices()
      d.blocks.value = [
        { id: 'b1', ip: '1.1.1.1', note: null, createdAt: '2026-08-01T00:00:00.000Z' },
        { id: 'b2', ip: '2.2.2.2', note: null, createdAt: '2026-08-01T00:00:00.000Z' }
      ]
      fetchMock.mockResolvedValue({})

      expect(await d.unblock('b1')).toBe(true)
      expect(d.blocks.value.map(b => b.id)).toEqual(['b2'])
    })

    it('keeps the block listed when unblocking fails', async () => {
      const d = useDevices()
      d.blocks.value = [{ id: 'b1', ip: '1.1.1.1', note: null, createdAt: '2026-08-01T00:00:00.000Z' }]
      fetchMock.mockRejectedValue({ message: 'denied' })

      expect(await d.unblock('b1')).toBe(false)
      expect(d.blocks.value).toHaveLength(1)
    })
  })

  describe('live', () => {
    it('opens a row feed and a shared presence topic, and announces this device', () => {
      useDevices().startLive('u1')

      // Unique-per-join row topic (gap recovery) + stable presence topic (cross-device).
      expect(rows().topic).toMatch(/^devices-rows:u1:\d+$/)
      expect(presence().topic).toBe('devices-presence:u1')
      expect(Object.keys(rows().tables).sort()).toEqual(['user_devices', 'user_ip_blocks'])
      // Presence is keyed by DEVICE, so several tabs on one machine are one dot.
      expect(presence().config).toMatchObject({ config: { presence: { key: 'this-device' } } })

      presence().statusCb!('SUBSCRIBED')
      expect(presence().tracked).toEqual([{ deviceKey: 'this-device' }])
    })

    // A failed join must not announce this device as present.
    it('announces nothing until the presence channel actually joins', () => {
      useDevices().startLive('u1')
      presence().statusCb!('CHANNEL_ERROR')
      expect(presence().tracked).toEqual([])
    })

    // A browser with no stable device key has nothing to announce; presence falls
    // back to an anonymous channel key so the subscription still works.
    it('skips the announcement when this browser has no device key', () => {
      deviceKey.mockReturnValue(null)
      useDevices().startLive('u1')

      expect(presence().config).toMatchObject({ config: { presence: { key: expect.stringMatching(/^anon-\d+$/) } } })
      presence().statusCb!('SUBSCRIBED')
      expect(presence().tracked).toEqual([])
    })

    it('is idempotent for the same account and rebinds on a switch', () => {
      const d = useDevices()
      d.startLive('u1')
      d.startLive('u1')
      // One row feed + one presence channel.
      expect(state.channels).toHaveLength(2)

      const firstRows = rows().topic
      const firstPresence = presence().topic
      d.startLive('u2')
      expect(state.channels).toHaveLength(4)
      expect(state.removed).toEqual(expect.arrayContaining([firstRows, firstPresence]))
    })

    // Gap recovery: Realtime never replays what a dead socket missed, so every
    // (re)SUBSCRIBE has to ask.
    it('re-reads the ledger when the row channel (re)subscribes', async () => {
      const d = useDevices()
      d.startLive('u1')
      fetchMock.mockClear()
      fetchMock.mockResolvedValue(response({ devices: [device({ id: 'fresh' })] }))

      rows().statusCb!('SUBSCRIBED')
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith('/api/devices')
        expect(d.devices.value.map((x) => x.id)).toEqual(['fresh'])
      })
    })

    // This is the revoke channel: the device being signed out receives its own
    // row update and acts on it.
    it('applies an updated device row', async () => {
      const d = useDevices()
      fetchMock.mockResolvedValue(response({ devices: [device({ id: 'd9', deviceKey: 'realtime-device' })] }))
      await d.load()
      d.startLive('u1')

      rows().tables.user_devices!({ eventType: 'UPDATE', new: deviceRow({ revoked_at: '2026-08-02T00:00:00.000Z', revoked_reason: 'user' }) })

      expect(d.devices.value).toHaveLength(1)
      expect(d.devices.value[0]!.revokedAt).toBe('2026-08-02T00:00:00.000Z')
      expect(d.activeDevices.value).toEqual([])
    })

    it('inserts a device seen for the first time elsewhere', () => {
      const d = useDevices()
      d.startLive('u1')

      rows().tables.user_devices!({ eventType: 'INSERT', new: deviceRow() })

      expect(d.devices.value.map(x => x.id)).toEqual(['d9'])
      expect(d.devices.value[0]).toMatchObject({ deviceKey: 'realtime-device', platform: 'linux', browser: 'Firefox' })
    })

    it('defaults an unknown platform and type rather than rendering null', () => {
      const d = useDevices()
      d.startLive('u1')

      rows().tables.user_devices!({ eventType: 'INSERT', new: deviceRow({ platform: null, device_type: null }) })

      expect(d.devices.value[0]).toMatchObject({ platform: 'unknown', deviceType: 'unknown' })
    })

    it('drops a deleted device and its history', async () => {
      const d = useDevices()
      fetchMock.mockResolvedValue(response({
        devices: [device({ id: 'd1' })],
        logins: [login({ id: 'l1', deviceId: 'd1' })]
      }))
      await d.load()
      d.startLive('u1')

      rows().tables.user_devices!({ eventType: 'DELETE', old: { id: 'd1' } })

      expect(d.devices.value).toEqual([])
      expect(d.logins.value).toEqual([])
    })

    it('applies block inserts and deletes', () => {
      const d = useDevices()
      d.startLive('u1')

      rows().tables.user_ip_blocks!({
        eventType: 'INSERT',
        new: { id: 'b1', ip: '3.3.3.3', note: 'bad', created_at: '2026-08-01T00:00:00.000Z' }
      })
      expect(d.blocks.value.map(b => b.id)).toEqual(['b1'])

      rows().tables.user_ip_blocks!({ eventType: 'DELETE', old: { id: 'b1' } })
      expect(d.blocks.value).toEqual([])
    })

    it('collapses every tab of one device into a single online key', () => {
      const d = useDevices()
      d.startLive('u1')
      presence().presenceRows = {
        'this-device': [{ deviceKey: 'this-device' }, { deviceKey: 'this-device' }],
        'other': [{ deviceKey: 'other-device' }],
        'anon': [{}]
      }

      presence().presence[0]!({})

      expect([...d.onlineKeys.value].sort()).toEqual(['other-device', 'this-device'])
    })

    it('stopLive drops both channels and everyone’s green dot', () => {
      const d = useDevices()
      d.startLive('u1')
      d.onlineKeys.value = new Set(['this-device'])

      d.stopLive()

      expect(state.removed).toHaveLength(2)
      expect(d.onlineKeys.value.size).toBe(0)
    })

    it('reset clears the whole ledger', async () => {
      const d = useDevices()
      fetchMock.mockResolvedValue(response({ devices: [device()], logins: [login({ id: 'l1', deviceId: 'd1' })] }))
      await d.load()
      d.startLive('u1')

      d.reset()

      expect(d.devices.value).toEqual([])
      expect(d.logins.value).toEqual([])
      expect(d.blocks.value).toEqual([])
      expect(d.loaded.value).toBe(false)
      expect(d.error.value).toBeNull()
      expect(state.removed).toHaveLength(2)
    })
  })

  it('shares one ledger between the panel and the check-in plugin', () => {
    useDevices().onlineKeys.value = new Set(['shared'])
    expect(useDevices().onlineKeys.value.has('shared')).toBe(true)
  })
})
