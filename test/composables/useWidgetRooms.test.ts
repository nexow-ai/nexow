// ONE socket per published widget, however many copies are on screen — the
// ref-counted realtime room registry behind ctx.room (migration 0127).
//
// What this protects:
//
//   * ONE channel per lineage on a STABLE topic. Two widgets running the same
//     published widget must share the socket (a second `.channel(sameTopic)`
//     racing `.on()` throws in realtime-js), and every participant must land on
//     the exact same topic string or they are simply in different rooms.
//   * Only the LAST release tears the channel down; a fresh acquire after that
//     builds a genuinely new one.
//   * Broadcast payloads arrive from strangers holding the anon key — a missing
//     event name or an oversized body is dropped on RECEIVE, and the same caps
//     refuse the SEND before it ever reaches the wire.
//   * The generation guard: removeChannel delivers a final CLOSED to the dead
//     channel's own status callback, which must never tear down or resubscribe
//     the healthy replacement that took its place.
//   * track() is deferred until the channel is actually joined — realtime
//     silently drops a track() on an unjoined channel, which would make the
//     viewer invisible to the room they consented to appear in.
//
// The registry is module-level, so every test gets a fresh module via
// vi.resetModules() + dynamic import.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

type StatusCb = (status: string) => void
type PgHandler = (payload: {
  eventType: string
  new?: Record<string, unknown> | null
  old?: Record<string, unknown> | null
}) => void
type BroadcastHandler = (msg: { payload?: unknown }) => void

interface FakeChannel {
  topic: string
  config: unknown
  /** realtime-js channel state; maybeTrack only fires when it reads 'joined'. */
  state: string
  pg: PgHandler[]
  bc: BroadcastHandler[]
  presenceHandlers: Record<string, Array<() => void>>
  statusCb: StatusCb | null
  sent: Array<Record<string, unknown>>
  tracked: Array<Record<string, unknown>>
  presenceRows: Record<string, unknown[]>
  on: (type: string, opts: Record<string, unknown>, cb: unknown) => FakeChannel
  subscribe: (cb: StatusCb) => FakeChannel
  send: (msg: Record<string, unknown>) => Promise<string>
  presenceState: () => Record<string, unknown[]>
  track: (meta: Record<string, unknown>) => Promise<string>
}

const state = {
  channels: [] as FakeChannel[],
  removed: [] as string[]
}

/** The wake hooks the registry installed, shared with the hoisted vi.mock. */
const wake = vi.hoisted(() => ({
  hooks: [] as Array<() => void | Promise<void>>,
  unbinds: [] as Array<() => void>
}))
vi.mock('~/sync/wake', () => ({
  onWake: (fn: () => void | Promise<void>) => {
    wake.hooks.push(fn)
    const unbind = vi.fn()
    wake.unbinds.push(unbind)
    return unbind
  },
  triggerWake: () => {},
  __resetWake: () => {}
}))

function makeChannel(topic: string, config: unknown): FakeChannel {
  const ch: FakeChannel = {
    topic,
    config,
    state: 'joining',
    pg: [],
    bc: [],
    presenceHandlers: {},
    statusCb: null,
    sent: [],
    tracked: [],
    presenceRows: {},
    on(type, opts, cb) {
      if (type === 'postgres_changes') ch.pg.push(cb as PgHandler)
      else if (type === 'broadcast') ch.bc.push(cb as BroadcastHandler)
      else (ch.presenceHandlers[String(opts.event)] ??= []).push(cb as () => void)
      return ch
    },
    // Stored, not invoked: the real client calls back asynchronously; tests
    // drive it explicitly to reach the state they need.
    subscribe(cb) {
      ch.statusCb = cb
      return ch
    },
    send(msg) {
      ch.sent.push(msg)
      return Promise.resolve('ok')
    },
    presenceState() {
      return ch.presenceRows
    },
    track(meta) {
      ch.tracked.push({ ...meta })
      return Promise.resolve('ok')
    }
  }
  return ch
}

const client = {
  channel: vi.fn((topic: string, config?: unknown) => {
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
      gt: () => chain,
      order: () => chain,
      limit: () => Promise.resolve({ data: [] }),
      maybeSingle: () => Promise.resolve({ data: null })
    }
    return chain
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)

/** Fresh module instance: the registry map lives at module scope. */
async function fresh() {
  vi.resetModules()
  const { useWidgetRooms } = await import('~/composables/widgets/useWidgetRooms')
  return useWidgetRooms()
}

function emitPg(ch: FakeChannel, payload: Parameters<PgHandler>[0]) {
  for (const h of ch.pg) h(payload)
}

function emitBroadcast(ch: FakeChannel, payload: unknown) {
  for (const h of ch.bc) h({ payload })
}

function emitPresence(ch: FakeChannel, event = 'sync') {
  for (const h of ch.presenceHandlers[event] ?? []) h()
}

const member = (id: string) => ({ id, username: null, name: null, avatarUrl: null })

beforeEach(() => {
  state.channels.length = 0
  state.removed.length = 0
  wake.hooks.length = 0
  wake.unbinds.length = 0
  client.channel.mockClear()
  client.removeChannel.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useWidgetRooms — the shared, ref-counted channel', () => {
  it('gives two consumers of the same lineage ONE channel on the stable topic', async () => {
    const { acquire } = await fresh()
    acquire('lin-1', {})

    expect(state.channels).toHaveLength(1)
    expect(state.channels[0]!.topic).toBe('widget-room:lin-1')

    acquire('lin-1', {})
    expect(state.channels).toHaveLength(1)
  })

  it('hands a late consumer the roster it missed the presence sync for', async () => {
    const { acquire } = await fresh()
    acquire('lin-1', {})
    const ch = state.channels[0]!
    ch.presenceRows = { u1: [{ id: 'u1', username: 'alice', name: 'Alice', avatarUrl: 'a.png' }] }
    emitPresence(ch)

    const onMembers = vi.fn()
    acquire('lin-1', { onMembers })

    expect(state.channels).toHaveLength(1)
    expect(onMembers).toHaveBeenCalledWith([
      { id: 'u1', username: 'alice', name: 'Alice', avatarUrl: 'a.png' }
    ])
  })

  it('keeps the channel while any handle is held; the LAST release removes it', async () => {
    const { acquire } = await fresh()
    const h1 = acquire('lin-2', {})
    const h2 = acquire('lin-2', {})

    h1.release()
    expect(state.removed).toHaveLength(0)

    h2.release()
    expect(state.removed).toEqual(['widget-room:lin-2'])
    // Teardown also lets go of the wake hook it installed on first acquire.
    expect(wake.unbinds[0]).toHaveBeenCalled()

    acquire('lin-2', {})
    expect(state.channels).toHaveLength(2)
    expect(state.channels[1]).not.toBe(state.channels[0])
  })

  it('release is idempotent — a double release cannot underflow the refcount', async () => {
    const { acquire } = await fresh()
    const h1 = acquire('lin-2b', {})
    const h2 = acquire('lin-2b', {})
    h1.release()
    h1.release()
    expect(state.removed).toHaveLength(0)
    h2.release()
    expect(state.removed).toHaveLength(1)
  })
})

describe('useWidgetRooms — broadcast receive validation', () => {
  it('fans a well-formed event out to every consumer with its sender', async () => {
    const { acquire } = await fresh()
    const onEvent = vi.fn()
    const onEvent2 = vi.fn()
    acquire('lin-3', { onEvent })
    acquire('lin-3', { onEvent: onEvent2 })

    emitBroadcast(state.channels[0]!, {
      event: 'ping',
      payload: { x: 1 },
      from: { id: 'u2', username: 'bob' }
    })

    const from = { id: 'u2', username: 'bob', name: null, avatarUrl: null }
    expect(onEvent).toHaveBeenCalledWith('ping', { x: 1 }, from)
    expect(onEvent2).toHaveBeenCalledWith('ping', { x: 1 }, from)
  })

  it('drops a payload with no event name — anyone with the anon key can reach the topic', async () => {
    const { acquire } = await fresh()
    const onEvent = vi.fn()
    acquire('lin-3', { onEvent })

    emitBroadcast(state.channels[0]!, { payload: { x: 1 }, from: member('u2') })
    emitBroadcast(state.channels[0]!, { event: 42, payload: {}, from: null })

    expect(onEvent).not.toHaveBeenCalled()
  })

  it('drops an oversized payload instead of delivering it', async () => {
    const { acquire } = await fresh()
    const onEvent = vi.fn()
    acquire('lin-3', { onEvent })

    emitBroadcast(state.channels[0]!, { event: 'blob', payload: 'x'.repeat(9000), from: null })

    expect(onEvent).not.toHaveBeenCalled()
  })
})

describe('useWidgetRooms — durable board changes', () => {
  it('delivers an INSERT/UPDATE row as a camelCased change', async () => {
    const { acquire } = await fresh()
    const onChange = vi.fn()
    acquire('lin-4', { onChange })

    emitPg(state.channels[0]!, {
      eventType: 'INSERT',
      new: { key: 'score', value: { n: 7 }, author_id: 'u1', updated_at: '2026-08-07T10:00:00.000Z' }
    })

    expect(onChange).toHaveBeenCalledWith({
      key: 'score',
      value: { n: 7 },
      authorId: 'u1',
      updatedAt: Date.parse('2026-08-07T10:00:00.000Z')
    })
  })

  it('delivers a DELETE as `deleted: true` with the value gone', async () => {
    const { acquire } = await fresh()
    const onChange = vi.fn()
    acquire('lin-4', { onChange })

    emitPg(state.channels[0]!, {
      eventType: 'DELETE',
      old: { key: 'score', updated_at: '2026-08-07T10:00:01.000Z' }
    })

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'score', value: null, deleted: true })
    )
  })

  it('ignores a row without a key rather than delivering garbage', async () => {
    const { acquire } = await fresh()
    const onChange = vi.fn()
    acquire('lin-4', { onChange })

    emitPg(state.channels[0]!, { eventType: 'UPDATE', new: { value: 1 } })

    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('useWidgetRooms — presence roster', () => {
  it('rebuilds the roster from presenceState on sync, deduped and validated', async () => {
    const { acquire } = await fresh()
    const onMembers = vi.fn()
    const handle = acquire('lin-5', { onMembers })
    const ch = state.channels[0]!

    ch.presenceRows = {
      a: [{ id: 'u1', username: 'alice', name: 'Alice', avatarUrl: 'a.png' }],
      // The same viewer on a second socket must not appear twice…
      b: [{ id: 'u1', username: 'alice', name: 'Alice', avatarUrl: 'a.png' }, { id: 'u2' }],
      // …and a meta with no id is not a member at all.
      c: [{ username: 'ghost' }]
    }
    emitPresence(ch)

    const roster = [
      { id: 'u1', username: 'alice', name: 'Alice', avatarUrl: 'a.png' },
      { id: 'u2', username: null, name: null, avatarUrl: null }
    ]
    expect(onMembers).toHaveBeenCalledWith(roster)
    expect(handle.members()).toEqual(roster)
  })
})

describe('useWidgetRooms — generation guard', () => {
  it("a dead channel's final CLOSED cannot resubscribe or tear down its replacement", async () => {
    vi.useFakeTimers()
    const { acquire } = await fresh()
    const h1 = acquire('lin-6', {})
    const old = state.channels[0]!
    h1.release()

    acquire('lin-6', {})
    expect(state.channels).toHaveLength(2)

    // removeChannel delivers this to the OLD callback after the swap.
    old.statusCb!('CLOSED')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(state.channels).toHaveLength(2)
    expect(state.removed).toHaveLength(1)

    // Control: the LIVE channel's CLOSED does schedule a backoff resubscribe —
    // proving the quiet above was the guard, not a broken observation.
    state.channels[1]!.statusCb!('CLOSED')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.channels).toHaveLength(3)
    expect(state.removed).toHaveLength(2)
  })
})

describe('useWidgetRooms — send()', () => {
  it('refuses an empty event name and an oversized payload; sends a valid one', async () => {
    const { acquire } = await fresh()
    const handle = acquire('lin-7', {})
    const ch = state.channels[0]!

    expect(handle.send('', { x: 1 }, null)).toBe(false)
    expect(handle.send('blob', 'x'.repeat(9000), null)).toBe(false)
    expect(ch.sent).toHaveLength(0)

    expect(handle.send('ping', { x: 1 }, member('me'))).toBe(true)
    expect(ch.sent).toEqual([
      {
        type: 'broadcast',
        event: 'widget',
        payload: { event: 'ping', payload: { x: 1 }, from: member('me') }
      }
    ])
  })

  it('returns false after release instead of touching a channel it gave up', async () => {
    const { acquire } = await fresh()
    const h1 = acquire('lin-7', {})
    acquire('lin-7', {})
    h1.release()
    expect(h1.send('ping', {}, null)).toBe(false)
    expect(state.channels[0]!.sent).toHaveLength(0)
  })
})

describe('useWidgetRooms — track()', () => {
  it('defers presence tracking until the channel is actually joined', async () => {
    const { acquire } = await fresh()
    const handle = acquire('lin-8', {})
    const ch = state.channels[0]!

    // Consent arrives before the socket is up: nothing to track onto yet.
    handle.track({ id: 'me', username: 'moi', name: null, avatarUrl: null })
    expect(ch.tracked).toHaveLength(0)

    // The real client flips state before the status callback fires.
    ch.state = 'joined'
    ch.statusCb!('SUBSCRIBED')

    expect(ch.tracked).toEqual([{ id: 'me', username: 'moi', name: null, avatarUrl: null }])
  })
})
