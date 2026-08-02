// Settings → Security. Two surfaces share ONE module-level copy — the panel and
// the alert plugin that toasts the moment an event lands — so the things worth
// pinning are the ones that would let those two disagree: the load is coalesced
// (both callers race at boot by design), a response that arrives after a sign-out
// is dropped rather than painted over a reset panel, and a REJECTED policy save
// leaves the toggle where it was, because the server is what actually enforces it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSecurityCenter } from '~/composables/account/useSecurityCenter'
import {
  DEFAULT_SECURITY_POLICY,
  type SecurityEventRecord,
  type SecurityOverviewResponse
} from '~/utils/security/securityContract'

type Handler = (payload: Record<string, unknown>) => void

interface FakeChannel {
  topic: string
  /** One entry per binding, in declaration order. */
  bindings: Array<{ event: string, table: string, filter: string, handler: Handler }>
  on: (type: string, opts: Record<string, unknown>, cb: Handler) => FakeChannel
  subscribe: () => FakeChannel
}

const state = { channels: [] as FakeChannel[], removed: [] as string[] }

function makeChannel(topic: string): FakeChannel {
  const ch: FakeChannel = {
    topic,
    bindings: [],
    on(_type, opts, cb) {
      ch.bindings.push({
        event: String(opts.event),
        table: String(opts.table),
        filter: String(opts.filter),
        handler: cb
      })
      return ch
    },
    subscribe: () => ch
  }
  return ch
}

const inertChannel = { on: () => inertChannel, subscribe: () => inertChannel }

const client = {
  channel: vi.fn((topic: string) => {
    if (!topic.startsWith('security:')) return inertChannel
    const ch = makeChannel(topic)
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
  })
}

const auth = { userId: ref<string | null>('u1'), isAuthenticated: ref(true) }
const mfa = { enrolled: ref(false), reset: vi.fn(), load: vi.fn(async () => {}) }
const appLock = { enabled: ref(false), lockNow: vi.fn() }
const storageMode = ref<'cloud' | 'local'>('cloud')

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useMfa', () => () => mfa)
mockNuxtImport('useAppLock', () => () => appLock)

vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  storageModeRef: () => storageMode
}))

const fetchMock = vi.fn(async (_url: string, _opts?: unknown): Promise<unknown> => ({}))
vi.stubGlobal('$fetch', fetchMock)

const live = () => state.channels.at(-1)!
const bindingFor = (table: string, event: string) =>
  live().bindings.find(b => b.table === table && b.event === event)!

function overview(over: Partial<SecurityOverviewResponse> = {}): SecurityOverviewResponse {
  return {
    policy: { alertsEnabled: true, allowedCountries: [], requireMfaForVault: false },
    events: [],
    recovery: { remaining: 8, total: 10, createdAt: '2026-07-01T00:00:00.000Z' },
    tier: 'supporter',
    ...over
  }
}

/** The mapped record the overview endpoint returns. */
function event(over: Partial<SecurityEventRecord> = {}): SecurityEventRecord {
  return {
    id: 'e1',
    occurredAt: '2026-08-01T10:00:00.000Z',
    kind: 'new_device',
    severity: 'warning',
    ip: '1.2.3.4',
    city: 'Madrid',
    country: 'Spain',
    countryCode: 'ES',
    subject: null,
    deviceId: 'd1',
    ...over
  }
}

/** The raw row realtime delivers (snake_case, straight off the table). */
function eventRow(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    occurred_at: '2026-08-01T10:00:00.000Z',
    kind: 'new_device',
    severity: 'warning',
    ip: '1.2.3.4',
    city: 'Madrid',
    country: 'Spain',
    country_code: 'ES',
    subject: null,
    device_id: 'd1',
    ...over
  }
}

function policyRow(over: Record<string, unknown> = {}) {
  return { alerts_enabled: true, allowed_countries: ['ES'], require_mfa_for_vault: false, ...over }
}

describe('useSecurityCenter', () => {
  beforeEach(() => {
    useSecurityCenter().reset()
    state.channels = []
    state.removed = []
    auth.userId.value = 'u1'
    mfa.enrolled.value = false
    appLock.enabled.value = false
    storageMode.value = 'cloud'
    vi.clearAllMocks()
    fetchMock.mockResolvedValue(overview())
  })

  describe('load', () => {
    it('adopts the whole overview', async () => {
      fetchMock.mockResolvedValue(overview({
        policy: { alertsEnabled: false, allowedCountries: ['ES', 'PT'], requireMfaForVault: true },
        events: [event()],
        tier: 'sponsor'
      }))
      const s = useSecurityCenter()

      await s.load()

      expect(s.policy.value).toEqual({ alertsEnabled: false, allowedCountries: ['ES', 'PT'], requireMfaForVault: true })
      expect(s.events.value).toHaveLength(1)
      expect(s.recovery.value.remaining).toBe(8)
      expect(s.serverTier.value).toBe('sponsor')
      expect(s.loaded.value).toBe(true)
      expect(s.loading.value).toBe(false)
    })

    it('does nothing while signed out', async () => {
      auth.userId.value = null
      await useSecurityCenter().load()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    // The alerts plugin and the panel both load the moment a session appears.
    it('coalesces concurrent loads into one request', async () => {
      const s = useSecurityCenter()
      await Promise.all([s.load(), s.load(), s.load()])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('allows a fresh load once the first has settled', async () => {
      const s = useSecurityCenter()
      await s.load()
      await s.load()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    // Adopting a response for the PREVIOUS account would paint its policy over a
    // panel that has already been reset.
    it('drops a response that lands after an account switch', async () => {
      let release: (v: unknown) => void = () => {}
      fetchMock.mockReturnValue(new Promise((r) => { release = r }))
      const s = useSecurityCenter()

      const pending = s.load()
      auth.userId.value = 'u2'
      release(overview({ tier: 'sponsor' }))
      await pending

      expect(s.serverTier.value).toBe('free')
      expect(s.loaded.value).toBe(false)
    })

    it('drops an ERROR that lands after an account switch too', async () => {
      let reject: (e: unknown) => void = () => {}
      fetchMock.mockReturnValue(new Promise((_r, rj) => { reject = rj }))
      const s = useSecurityCenter()

      const pending = s.load()
      auth.userId.value = 'u2'
      reject({ message: 'stale failure' })
      await pending

      expect(s.error.value).toBeNull()
    })

    it('surfaces the server’s message and stays unloaded on failure', async () => {
      fetchMock.mockRejectedValue({ data: { statusMessage: 'Session expired' } })
      const s = useSecurityCenter()

      await s.load()

      expect(s.error.value).toBe('Session expired')
      expect(s.loaded.value).toBe(false)
      expect(s.loading.value).toBe(false)
    })

    it('re-reads only the recovery bookkeeping, and swallows its failures', async () => {
      const s = useSecurityCenter()
      fetchMock.mockResolvedValue(overview({ recovery: { remaining: 2, total: 10, createdAt: null } }))
      await s.refreshRecovery()
      expect(s.recovery.value.remaining).toBe(2)

      fetchMock.mockRejectedValue(new Error('offline'))
      await expect(s.refreshRecovery()).resolves.toBeUndefined()
      expect(s.error.value).toBeNull()
      expect(s.recovery.value.remaining).toBe(2)
    })
  })

  describe('savePolicy', () => {
    it('adopts the server’s echo of the saved policy', async () => {
      const saved = { alertsEnabled: true, allowedCountries: ['ES'], requireMfaForVault: true }
      fetchMock.mockResolvedValue({ policy: saved })
      const s = useSecurityCenter()

      expect(await s.savePolicy({ requireMfaForVault: true })).toEqual({})

      expect(fetchMock).toHaveBeenCalledWith('/api/security/policy', {
        method: 'POST',
        body: { requireMfaForVault: true }
      })
      expect(s.policy.value).toEqual(saved)
    })

    // The server enforces the guard; showing a toggle it rejected would tell
    // someone they are protected when they are not.
    it('leaves the toggle where it was when the server refuses', async () => {
      const s = useSecurityCenter()
      await s.load()
      const before = { ...s.policy.value }
      fetchMock.mockRejectedValue({ data: { statusMessage: 'Sponsor plan required' } })

      const res = await s.savePolicy({ allowedCountries: ['ES'] })

      expect(res.error).toBe('Sponsor plan required')
      expect(s.policy.value).toEqual(before)
    })

    // A 409 carries WHY (would lock you out / enrol 2FA first), and the panel
    // renders that detail — so it has to survive the error mapping.
    it('passes the rejection detail back to the panel', async () => {
      fetchMock.mockRejectedValue({
        statusMessage: 'Would lock you out',
        data: { data: { reason: 'current_country_excluded', country: 'ES' } }
      })

      const res = await useSecurityCenter().savePolicy({ allowedCountries: ['PT'] })

      expect(res.error).toBe('Would lock you out')
      expect(res.data).toEqual({ reason: 'current_country_excluded', country: 'ES' })
    })
  })

  describe('posture', () => {
    // The ring recomputes from live state, so flipping a control moves it now
    // rather than after a refetch.
    it('improves as controls are turned on, without a reload', async () => {
      const s = useSecurityCenter()
      await s.load()
      const before = s.posture.value.score

      mfa.enrolled.value = true
      appLock.enabled.value = true
      storageMode.value = 'local'

      expect(s.posture.value.score).toBeGreaterThan(before)
    })

    it('arms the location guard as soon as a country is listed', async () => {
      const s = useSecurityCenter()
      expect(s.locationGuardArmed.value).toBe(false)

      fetchMock.mockResolvedValue(overview({
        policy: { alertsEnabled: true, allowedCountries: ['ES'], requireMfaForVault: false }
      }))
      await s.load()

      expect(s.locationGuardArmed.value).toBe(true)
    })
  })

  describe('live', () => {
    it('subscribes to events and policy for this account', () => {
      useSecurityCenter().startLive('u1')

      expect(live().topic).toMatch(/^security:u1:\d+$/)
      expect(live().bindings.map(b => `${b.table}:${b.event}`)).toEqual([
        'user_security_events:INSERT',
        'user_security_events:DELETE',
        'user_security_policy:*'
      ])
      for (const b of live().bindings) expect(b.filter).toBe('user_id=eq.u1')
    })

    it('is idempotent per account and rebinds on a switch', () => {
      const s = useSecurityCenter()
      s.startLive('u1')
      s.startLive('u1')
      expect(state.channels).toHaveLength(1)

      const first = live().topic
      s.startLive('u2')
      expect(state.channels).toHaveLength(2)
      expect(state.removed).toEqual([first])
    })

    it('prepends a live event and tells the listeners', () => {
      const s = useSecurityCenter()
      const heard = vi.fn()
      const off = s.onEvent(heard)
      s.startLive('u1')

      bindingFor('user_security_events', 'INSERT').handler({ new: eventRow() })

      expect(s.events.value[0]).toMatchObject({ id: 'e1', kind: 'new_device', severity: 'warning', city: 'Madrid' })
      expect(heard).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1' }))
      off()
    })

    // The trim trigger can replay an id already held; toasting the same sign-in
    // twice is exactly what a security alert must not do.
    it('ignores an event id it already has', () => {
      const s = useSecurityCenter()
      const heard = vi.fn()
      const off = s.onEvent(heard)
      s.startLive('u1')

      bindingFor('user_security_events', 'INSERT').handler({ new: eventRow() })
      bindingFor('user_security_events', 'INSERT').handler({ new: eventRow() })

      expect(s.events.value).toHaveLength(1)
      expect(heard).toHaveBeenCalledTimes(1)
      off()
    })

    it('stops telling a listener that unsubscribed', () => {
      const s = useSecurityCenter()
      const heard = vi.fn()
      s.onEvent(heard)()
      s.startLive('u1')

      bindingFor('user_security_events', 'INSERT').handler({ new: eventRow() })
      expect(heard).not.toHaveBeenCalled()
    })

    // An unknown kind or severity from a newer server must still render as an
    // entry rather than blanking the row.
    it('falls back for an unrecognised kind or severity', () => {
      const s = useSecurityCenter()
      s.startLive('u1')

      bindingFor('user_security_events', 'INSERT').handler({
        new: eventRow({ kind: 'from-the-future', severity: 'apocalyptic' })
      })

      expect(s.events.value[0]).toMatchObject({ kind: 'policy_changed', severity: 'info' })
    })

    it('drops a trimmed event', () => {
      const s = useSecurityCenter()
      s.startLive('u1')
      bindingFor('user_security_events', 'INSERT').handler({ new: eventRow() })

      bindingFor('user_security_events', 'DELETE').handler({ old: { id: 'e1' } })

      expect(s.events.value).toEqual([])
    })

    // A toggle flipped on the laptop is already flipped when you look at the phone.
    it('adopts a policy changed on another device', () => {
      const s = useSecurityCenter()
      s.startLive('u1')

      bindingFor('user_security_policy', '*').handler({
        eventType: 'UPDATE',
        new: policyRow({ require_mfa_for_vault: true })
      })

      expect(s.policy.value).toEqual({
        alertsEnabled: true,
        allowedCountries: ['ES'],
        requireMfaForVault: true
      })
    })

    it('falls back to the defaults when the policy row is deleted', () => {
      const s = useSecurityCenter()
      s.startLive('u1')
      bindingFor('user_security_policy', '*').handler({ eventType: 'UPDATE', new: policyRow() })

      bindingFor('user_security_policy', '*').handler({ eventType: 'DELETE', old: { id: 'p1' } })

      expect(s.policy.value).toEqual({ ...DEFAULT_SECURITY_POLICY, allowedCountries: [] })
    })

    it('tolerates a policy row with no country list', () => {
      const s = useSecurityCenter()
      s.startLive('u1')

      bindingFor('user_security_policy', '*').handler({
        eventType: 'UPDATE',
        new: policyRow({ allowed_countries: null })
      })

      expect(s.policy.value.allowedCountries).toEqual([])
    })

    it('reset drops the channel and every cached value', async () => {
      const s = useSecurityCenter()
      await s.load()
      s.startLive('u1')

      s.reset()

      expect(state.removed).toHaveLength(1)
      expect(s.events.value).toEqual([])
      expect(s.recovery.value).toEqual({ remaining: 0, total: 0, createdAt: null })
      expect(s.serverTier.value).toBe('free')
      expect(s.loaded.value).toBe(false)
      expect(s.error.value).toBeNull()
      expect(s.policy.value).toEqual({ ...DEFAULT_SECURITY_POLICY, allowedCountries: [] })
    })
  })

  it('shares one copy between the panel and the alert plugin', () => {
    useSecurityCenter().serverTier.value = 'sponsor'
    expect(useSecurityCenter().serverTier.value).toBe('sponsor')
  })
})
