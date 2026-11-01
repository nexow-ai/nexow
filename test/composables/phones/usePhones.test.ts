// The phones store (app/composables/phones/usePhones.ts): the owner's rows
// mirrored over Realtime, notify-then-fetch, plus the API client every phone
// surface calls.
//
// What these tests protect:
//
//   * the subscription is the OWNER's, on both tables, and the first SUBSCRIBE is
//     what loads the rows (there is no separate initial fetch);
//   * events are advisory: a burst becomes ONE re-select, and the re-select is the
//     truth (a row the server deleted disappears);
//   * an inbox re-reads only when it is open, debounced per phone;
//   * a load that started for the previous account never paints over the next;
//   * API refusals come back as codes the components translate.
//
// startLiveChannel is faked at its module seam (its own reconnect logic has its
// own tests); the Supabase client is an in-memory query builder; $fetch is stubbed.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { usePhones, PhoneApiError, type PhoneRow } from '~/composables/phones/usePhones'

type Row = Record<string, any>

const live = vi.hoisted(() => ({
  opts: [] as { name: string; onResync?: () => void }[],
  handlers: [] as { table: string; filter: string; cb: (payload: unknown) => void }[],
  stops: 0
}))

vi.mock('~/sync/liveChannel', () => ({
  startLiveChannel: (opts: { name: string; bind: (ch: unknown) => unknown; onResync?: () => void }) => {
    live.opts.push(opts)
    const ch = {
      on: (_event: string, filter: { table: string; filter: string }, cb: (payload: unknown) => void) => {
        live.handlers.push({ table: filter.table, filter: filter.filter, cb })
        return ch
      }
    }
    opts.bind(ch)
    return { stop: () => { live.stops++ } }
  }
}))

const db = vi.hoisted(() => ({
  phones: [] as Row[],
  messages: [] as Row[],
  selects: [] as { table: string; filters: [string, unknown][] }[],
  /** When set, every query parks until the test releases it, in any order. */
  hold: false,
  held: [] as { filters: [string, unknown][]; release: () => void }[]
}))

const client = {
  from: (table: string) => {
    const filters: [string, unknown][] = []
    db.selects.push({ table, filters })
    const rows = () => (table === 'phones' ? db.phones : db.messages).filter((r) => filters.every(([c, v]) => r[c] === v))
    const settle = <T>(make: () => T): Promise<T> => {
      if (!db.hold) return Promise.resolve(make())
      return new Promise((resolve) => db.held.push({ filters, release: () => resolve(make()) }))
    }
    const chain = {
      select: () => chain,
      eq: (col: string, value: unknown) => { filters.push([col, value]); return chain },
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => settle(() => ({ data: rows()[0] ?? null, error: null })),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        settle(() => ({ data: rows(), error: null })).then(resolve, reject)
    }
    return chain
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
// Keep the phones plugin's own start() out of this file's counts.
mockNuxtImport('useAuth', () => () => ({ userId: ref<string | null>(null), isAuthenticated: ref(false) }))

const fetchMock = vi.fn(async (_url: string, _opts?: Row): Promise<unknown> => ({}))
vi.stubGlobal('$fetch', fetchMock)

function phone(over: Partial<PhoneRow> & { user_id?: string } = {}): Row {
  return {
    id: 'p1',
    user_id: 'u1',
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
    rent_paid_until: null,
    pause_reason: null,
    error: null,
    created_at: '2026-10-19T00:00:00.000Z',
    updated_at: '2026-10-19T00:00:00.000Z',
    ...over
  }
}

/** What the real channel does on its first SUBSCRIBE. */
const subscribe = () => live.opts.at(-1)!.onResync?.()
const fire = (table: string, payload: unknown = {}) => {
  for (const h of live.handlers.filter((x) => x.table === table)) h.cb(payload)
}
const selectsOf = (table: string) => db.selects.filter((s) => s.table === table)
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

function httpError(status: number, data: Row = {}) {
  return Object.assign(new Error('boom'), { statusCode: status, data: { statusMessage: 'Refused', data } })
}

beforeEach(() => {
  usePhones().stop()
  live.opts = []
  live.handlers = []
  live.stops = 0
  db.phones = []
  db.messages = []
  db.selects = []
  db.hold = false
  db.held = []
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({})
})

afterEach(() => {
  vi.useRealTimers()
})

describe('usePhones — live mirror', () => {
  it("subscribes to the owner's phones and messages, and the first subscribe loads the rows in creation order", async () => {
    db.phones = [
      phone({ id: 'b', created_at: '2026-10-19T02:00:00.000Z' }),
      phone({ id: 'a', created_at: '2026-10-19T01:00:00.000Z' }),
      phone({ id: 'theirs', user_id: 'u2' })
    ]
    const store = usePhones()
    store.start('u1')

    expect(live.handlers.map((h) => [h.table, h.filter])).toEqual([
      ['phones', 'user_id=eq.u1'],
      ['phone_messages', 'user_id=eq.u1']
    ])
    expect(store.loaded.value).toBe(false)
    subscribe()
    await flush()
    expect(store.loaded.value).toBe(true)
    expect(store.list.value.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('folds a burst of row events into one re-select, and the re-select is the truth', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    db.phones = [phone({ id: 'p1' })]
    const store = usePhones()
    store.start('u1')
    subscribe()
    await flush()
    expect(store.get('p1')).toBeTruthy()

    // The server finished tearing p1 down and created p2.
    db.phones = [phone({ id: 'p2' })]
    const before = selectsOf('phones').length
    fire('phones')
    fire('phones')
    fire('phones')
    expect(selectsOf('phones').length).toBe(before)
    await vi.advanceTimersByTimeAsync(150)
    await flush()
    expect(selectsOf('phones').length).toBe(before + 1)
    expect(store.get('p1')).toBeUndefined()
    expect(store.get('p2')?.id).toBe('p2')
  })

  it('re-reads an open inbox once per burst, and leaves closed inboxes alone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const store = usePhones()
    store.start('u1')
    const box = store.messages('inbox-open')
    db.messages = [{ id: 'm1', phone_id: 'inbox-open', body: 'code 1' }]

    fire('phone_messages', { new: { phone_id: 'inbox-open' } })
    fire('phone_messages', { new: { phone_id: 'inbox-open' } })
    fire('phone_messages', { new: { phone_id: 'inbox-closed' } })
    await vi.advanceTimersByTimeAsync(150)
    await flush()

    const reads = selectsOf('phone_messages').map((s) => s.filters.find(([c]) => c === 'phone_id')?.[1])
    expect(reads).toEqual(['inbox-open'])
    expect(box.value.map((m) => m.id)).toEqual(['m1'])
  })

  it('never paints a load that started for the previous account', async () => {
    db.phones = [phone({ id: 'old', user_id: 'u1' }), phone({ id: 'new', user_id: 'u2' })]
    db.hold = true
    const store = usePhones()
    store.start('u1')
    subscribe()
    store.start('u2')
    subscribe()
    expect(live.stops).toBe(1)
    // `await` reaches a thenable's then() a microtask later: let both queries park.
    await flush()
    expect(db.held).toHaveLength(2)

    const forUser = (u: string) => db.held.find((h) => h.filters.some(([c, v]) => c === 'user_id' && v === u))!
    // The new account's answer lands first; the old one arrives late.
    forUser('u2').release()
    await flush()
    forUser('u1').release()
    await flush()
    expect(store.list.value.map((p) => p.id)).toEqual(['new'])
  })

  it('stop forgets the rows, empties the inboxes and drops the countries cache', async () => {
    db.phones = [phone()]
    const store = usePhones()
    store.start('u1')
    subscribe()
    await flush()
    const box = store.messages('p1')
    box.value = [{ id: 'm1' } as never]
    fetchMock.mockResolvedValue({ termsVersion: 't', minuteCents: 6, minuteCredits: 1, countries: [] })
    await store.countries()

    store.stop()
    expect(store.list.value).toEqual([])
    expect(store.loaded.value).toBe(false)
    // The same ref components hold, now empty.
    expect(store.messages('p1')).toBe(box)
    expect(box.value).toEqual([])
    await store.countries()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('ensure fetches a phone the store has not seen, once', async () => {
    db.phones = [phone({ id: 'late' })]
    const store = usePhones()
    expect((await store.ensure('late'))?.id).toBe('late')
    expect(await store.ensure('late')).toBe(store.get('late'))
    expect(selectsOf('phones')).toHaveLength(1)
    expect(await store.ensure('missing')).toBeNull()
  })
})

describe('usePhones — API client', () => {
  it('turns refusals into codes', async () => {
    const store = usePhones()
    const codeOf = async (err: unknown) => {
      fetchMock.mockRejectedValueOnce(err)
      try {
        await store.create({ withNumber: true, countryCode: 'US', termsVersion: '2026-11' })
      } catch (e) {
        expect(e).toBeInstanceOf(PhoneApiError)
        return (e as PhoneApiError).code
      }
      throw new Error('expected a refusal')
    }
    expect(await codeOf(httpError(402, { error: 'plan_required', requiredTier: 'sponsor' }))).toBe('plan_required')
    expect(await codeOf(httpError(402, { error: 'phone_limit' }))).toBe('phone_limit')
    expect(await codeOf(httpError(503))).toBe('not_configured')
    expect(await codeOf(httpError(503, { error: 'numbers_not_configured' }))).toBe('numbers_not_configured')
    expect(await codeOf(httpError(404))).toBe('not_found')
    expect(await codeOf(httpError(500, { error: 'something new' }))).toBe('unknown')
  })

  it('keeps the data a refusal carried', async () => {
    fetchMock.mockRejectedValueOnce(httpError(402, { error: 'plan_required', requiredTier: 'sponsor' }))
    const err = (await usePhones().power('p1', true).catch((e: unknown) => e)) as PhoneApiError
    expect(err.status).toBe(402)
    expect(err.data).toMatchObject({ requiredTier: 'sponsor' })
  })

  it('absorbs the row a transition answers with, and drops one the server says is gone', async () => {
    const store = usePhones()
    fetchMock.mockResolvedValueOnce({ phone: phone({ id: 'p1', status: 'starting', power: 'on' }) })
    await store.power('p1', true)
    expect(fetchMock).toHaveBeenLastCalledWith('/api/phones/p1/power', { method: 'POST', body: { power: 'on' } })
    expect(store.get('p1')?.status).toBe('starting')

    fetchMock.mockResolvedValueOnce({ phone: null })
    await store.sync('p1')
    expect(store.get('p1')).toBeUndefined()
  })

  it('sends the heartbeat as keepalive, so it survives the tab closing', async () => {
    await usePhones().heartbeat('p1')
    expect(fetchMock).toHaveBeenCalledWith('/api/phones/p1/heartbeat', { method: 'POST', body: {}, keepalive: true })
  })

  it('asks for the countries once, and again after a failure', async () => {
    const store = usePhones()
    fetchMock.mockRejectedValueOnce(httpError(503))
    await expect(store.countries()).rejects.toBeInstanceOf(PhoneApiError)
    fetchMock.mockResolvedValue({ termsVersion: 't', minuteCents: 6, minuteCredits: 1, countries: [] })
    await store.countries()
    await store.countries()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('marks a message delivered before the server confirms, and re-queues it', async () => {
    const store = usePhones()
    const box = store.messages('p-ack')
    box.value = [{ id: 'm1', delivered_to_device_at: null } as never]
    const ack = store.ackMessage('p-ack', 'm1')
    expect(box.value[0]!.delivered_to_device_at).not.toBeNull()
    await ack
    expect(fetchMock).toHaveBeenLastCalledWith('/api/phones/p-ack/messages/m1/ack', { method: 'POST', body: {} })

    await store.requeueMessage('p-ack', 'm1')
    expect(box.value[0]!.delivered_to_device_at).toBeNull()
    expect(fetchMock).toHaveBeenLastCalledWith('/api/phones/p-ack/messages/m1/requeue', { method: 'POST', body: {} })
  })
})
