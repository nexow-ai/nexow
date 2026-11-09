// ONE socket per (deployment, channel), however many copies of the app are on
// screen — the ref-counted realtime registry behind ctx.realtime.subscribe.
//
// What this protects:
//
//   * ONE channel per (deployment, channel) on a STABLE PRIVATE topic
//     `widget-app:<deploymentId>:<channel>`. Two copies share the socket (a
//     second `.channel(sameTopic)` racing `.on()` throws), a different channel
//     of the same deployment gets its OWN socket (a public channel and a
//     members-only one must never share one), and the topic is marked private
//     so realtime.messages RLS gates it.
//   * Only the LAST release tears the channel down; a fresh acquire after that
//     builds a genuinely new one.
//   * Receive caps: a missing/over-long event name or an oversized payload is
//     dropped; the publisher's `{ payload, from, at }` envelope is unwrapped and
//     a bare payload still delivers.
//   * The generation guard: removeChannel delivers a final CLOSED to the dead
//     channel's own callback, which must never resubscribe the replacement.
//   * A wake while the socket is down rejoins immediately (the OS froze the
//     backoff timer).
//   * Member realtime (sandbox-v38): send() waits for the join, broadcasts the
//     `{ payload, from, at }` envelope and loops it back to the OTHER consumers
//     of the socket (the server does not echo to the sender); the presence
//     roster is deduped by user id and pushed to every consumer; tracking is a
//     per-handle claim — the socket tracks only after SUBSCRIBED, re-tracks on a
//     rejoin, and untracks only when the LAST claim is withdrawn.
//
// The registry is module-level, so every test gets a fresh module via
// vi.resetModules() + dynamic import (useWidgetRooms.test precedent).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

type StatusCb = (status: string) => void
type BroadcastHandler = (msg: { event?: unknown; payload?: unknown }) => void

interface FakeChannel {
  topic: string
  config: unknown
  state: string
  bc: BroadcastHandler[]
  presence: Array<() => void>
  presenceMetas: Record<string, unknown[]>
  statusCb: StatusCb | null
  sent: Array<Record<string, unknown>>
  sendResult: string
  track: ReturnType<typeof vi.fn>
  untrack: ReturnType<typeof vi.fn>
  on: (type: string, opts: Record<string, unknown>, cb: unknown) => FakeChannel
  subscribe: (cb: StatusCb) => FakeChannel
  send: (msg: Record<string, unknown>) => Promise<string>
  presenceState: () => Record<string, unknown[]>
}

const state = {
  channels: [] as FakeChannel[],
  removed: [] as string[]
}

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
    bc: [],
    presence: [],
    presenceMetas: {},
    statusCb: null,
    sent: [],
    sendResult: 'ok',
    track: vi.fn(async () => 'ok'),
    untrack: vi.fn(async () => 'ok'),
    on(type, _opts, cb) {
      if (type === 'broadcast') ch.bc.push(cb as BroadcastHandler)
      else if (type === 'presence') ch.presence.push(cb as () => void)
      else throw new Error(`unexpected listener kind ${type}`)
      return ch
    },
    subscribe(cb) {
      ch.statusCb = cb
      return ch
    },
    async send(msg) {
      ch.sent.push(msg)
      return ch.sendResult
    },
    presenceState() {
      return ch.presenceMetas
    }
  }
  return ch
}

/** Join the socket the way realtime-js does: state first, then the callback. */
function joined(ch: FakeChannel) {
  ch.state = 'joined'
  ch.statusCb!('SUBSCRIBED')
}

/** A presence sync with `metas` keyed by presence key. */
function presenceSync(ch: FakeChannel, metas: Record<string, unknown[]>) {
  ch.presenceMetas = metas
  for (const h of ch.presence) h()
}

const alice = { id: 'u-alice', username: 'alice', name: 'Alice', avatarUrl: null }
const bob = { id: 'u-bob', username: 'bob', name: null, avatarUrl: 'b.png' }

const client = {
  channel: vi.fn((topic: string, config?: unknown) => {
    const ch = makeChannel(topic, config)
    state.channels.push(ch)
    return ch
  }),
  removeChannel: vi.fn((ch: FakeChannel) => {
    state.removed.push(ch.topic)
    return Promise.resolve('ok')
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)

async function fresh() {
  vi.resetModules()
  const mod = await import('~/composables/widgets/useWidgetAppChannels')
  return { ...mod.useWidgetAppChannels(), decodeAppEvent: mod.decodeAppEvent }
}

function emit(ch: FakeChannel, event: unknown, payload: unknown) {
  for (const h of ch.bc) h({ event, payload })
}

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

describe('useWidgetAppChannels — the shared, ref-counted channel', () => {
  it('gives two consumers of the same (deployment, channel) ONE private channel on the stable topic', async () => {
    const { acquire } = await fresh()
    acquire('dep-1', 'ticks', { onEvent: vi.fn() })
    acquire('dep-1', 'ticks', { onEvent: vi.fn() })

    expect(state.channels).toHaveLength(1)
    expect(state.channels[0]!.topic).toBe('widget-app:dep-1:ticks')
    expect(state.channels[0]!.config).toMatchObject({ config: { private: true, broadcast: { self: false } } })
  })

  it('keeps a members-only channel on its own socket, apart from a public one', async () => {
    const { acquire } = await fresh()
    acquire('dep-1', 'public-feed', { onEvent: vi.fn() })
    acquire('dep-1', 'members-only', { onEvent: vi.fn() })

    expect(state.channels.map((c) => c.topic)).toEqual([
      'widget-app:dep-1:public-feed',
      'widget-app:dep-1:members-only'
    ])
  })

  it('keeps the channel while any handle is held; the LAST release removes it and its wake hook', async () => {
    const { acquire } = await fresh()
    const h1 = acquire('dep-2', 'ticks', { onEvent: vi.fn() })
    const h2 = acquire('dep-2', 'ticks', { onEvent: vi.fn() })

    h1.release()
    h1.release()
    expect(state.removed).toHaveLength(0)

    h2.release()
    expect(state.removed).toEqual(['widget-app:dep-2:ticks'])
    expect(wake.unbinds[0]).toHaveBeenCalled()

    acquire('dep-2', 'ticks', { onEvent: vi.fn() })
    expect(state.channels).toHaveLength(2)
    expect(state.channels[1]).not.toBe(state.channels[0])
  })
})

describe('useWidgetAppChannels — receive validation', () => {
  it('unwraps the publisher envelope and fans out to every consumer', async () => {
    const { acquire } = await fresh()
    const a = vi.fn()
    const b = vi.fn()
    acquire('dep-3', 'ticks', { onEvent: a })
    acquire('dep-3', 'ticks', { onEvent: b })

    emit(state.channels[0]!, 'fill', { payload: { px: 1 }, from: 'u9', at: 1_700_000_000_000 })

    expect(a).toHaveBeenCalledWith('fill', { px: 1 }, 'u9', 1_700_000_000_000)
    expect(b).toHaveBeenCalledWith('fill', { px: 1 }, 'u9', 1_700_000_000_000)
  })

  it('still delivers a bare (non-envelope) payload, with no sender and a local timestamp', async () => {
    const { acquire } = await fresh()
    const onEvent = vi.fn()
    acquire('dep-3', 'ticks', { onEvent })
    const before = Date.now()

    emit(state.channels[0]!, 'tick', { px: 2 })

    expect(onEvent).toHaveBeenCalledTimes(1)
    const [event, payload, from, at] = onEvent.mock.calls[0] as [string, unknown, string | null, number]
    expect([event, payload, from]).toEqual(['tick', { px: 2 }, null])
    expect(at).toBeGreaterThanOrEqual(before)
  })

  it('drops a missing or over-long event name and an oversized payload', async () => {
    const { acquire } = await fresh()
    const onEvent = vi.fn()
    acquire('dep-3', 'ticks', { onEvent })
    const ch = state.channels[0]!

    emit(ch, undefined, { payload: 1 })
    emit(ch, 'x'.repeat(65), { payload: 1 })
    emit(ch, 'blob', { payload: 'x'.repeat(9000), from: null, at: 1 })
    emit(ch, 'blob', 'x'.repeat(9000))

    expect(onEvent).not.toHaveBeenCalled()
  })

  it('decodeAppEvent: a consumer that throws does not stop the others', async () => {
    const { acquire } = await fresh()
    const boom = vi.fn(() => { throw new Error('widget bug') })
    const fine = vi.fn()
    acquire('dep-3', 'ticks', { onEvent: boom })
    acquire('dep-3', 'ticks', { onEvent: fine })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})

    emit(state.channels[0]!, 'tick', { payload: 1, at: 5 })

    expect(fine).toHaveBeenCalledWith('tick', 1, null, 5)
    err.mockRestore()
  })
})

describe('useWidgetAppChannels — generation guard and recovery', () => {
  it("a dead channel's final CLOSED cannot resubscribe or tear down its replacement", async () => {
    vi.useFakeTimers()
    const { acquire } = await fresh()
    const h1 = acquire('dep-4', 'ticks', { onEvent: vi.fn() })
    const old = state.channels[0]!
    h1.release()

    acquire('dep-4', 'ticks', { onEvent: vi.fn() })
    expect(state.channels).toHaveLength(2)

    old.statusCb!('CLOSED')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(state.channels).toHaveLength(2)
    expect(state.removed).toHaveLength(1)

    // Control: the LIVE channel's CLOSED does schedule a backoff resubscribe.
    state.channels[1]!.statusCb!('CLOSED')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.channels).toHaveLength(3)
    expect(state.removed).toHaveLength(2)
  })

  it('a wake while the socket is down rejoins at once instead of waiting out the backoff', async () => {
    vi.useFakeTimers()
    const { acquire } = await fresh()
    acquire('dep-5', 'ticks', { onEvent: vi.fn() })
    const ch = state.channels[0]!
    ch.state = 'closed'
    ch.statusCb!('CHANNEL_ERROR')
    expect(state.channels).toHaveLength(1)

    await wake.hooks[0]!()

    expect(state.channels).toHaveLength(2)
    expect(state.removed).toEqual(['widget-app:dep-5:ticks'])
    // The frozen backoff timer was cancelled — it must not fire a THIRD join.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.channels).toHaveLength(2)
  })

  it('a wake while the socket is healthy is a no-op', async () => {
    const { acquire } = await fresh()
    acquire('dep-6', 'ticks', { onEvent: vi.fn() })
    state.channels[0]!.state = 'joined'

    await wake.hooks[0]!()

    expect(state.channels).toHaveLength(1)
    expect(state.removed).toHaveLength(0)
  })
})

describe('useWidgetAppChannels — member publish (send)', () => {
  it('waits for the join, then broadcasts the envelope and loops it back to the OTHER consumers only', async () => {
    const { acquire } = await fresh()
    const senderSide = vi.fn()
    const otherCopy = vi.fn()
    const h = acquire('dep-7', 'room', { onEvent: senderSide })
    acquire('dep-7', 'room', { onEvent: otherCopy })
    const ch = state.channels[0]!

    const pending = h.send('cursor', { x: 3 }, 'u-alice')
    await Promise.resolve()
    expect(ch.sent).toHaveLength(0)
    joined(ch)

    await expect(pending).resolves.toBe(true)
    expect(ch.sent).toHaveLength(1)
    const msg = ch.sent[0]!
    expect(msg).toMatchObject({ type: 'broadcast', event: 'cursor' })
    const env = msg.payload as { payload: unknown; from: string; at: number }
    expect(env.payload).toEqual({ x: 3 })
    expect(env.from).toBe('u-alice')
    expect(typeof env.at).toBe('number')
    expect(otherCopy).toHaveBeenCalledWith('cursor', { x: 3 }, 'u-alice', env.at)
    expect(senderSide).not.toHaveBeenCalled()
  })

  it('answers false when the socket never joins, when the server refuses, and after release', async () => {
    vi.useFakeTimers()
    const { acquire } = await fresh()
    const h = acquire('dep-8', 'room', { onEvent: vi.fn() })
    const ch = state.channels[0]!

    const never = h.send('ping', null, 'u-alice')
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(never).resolves.toBe(false)
    expect(ch.sent).toHaveLength(0)

    joined(ch)
    ch.sendResult = 'error'
    await expect(h.send('ping', null, 'u-alice')).resolves.toBe(false)

    h.release()
    await expect(h.send('ping', null, 'u-alice')).resolves.toBe(false)
  })

  it('a send waiting on the join answers false the moment the last handle goes', async () => {
    const { acquire } = await fresh()
    const h = acquire('dep-9', 'room', { onEvent: vi.fn() })
    const pending = h.send('ping', null, 'u-alice')
    h.release()
    await expect(pending).resolves.toBe(false)
  })
})

describe('useWidgetAppChannels — presence', () => {
  it('rebuilds the roster from presenceState, deduped by user id, and pushes it to every consumer', async () => {
    const { acquire } = await fresh()
    const a = vi.fn()
    const b = vi.fn()
    const h = acquire('dep-10', 'room', { onEvent: vi.fn(), onMembers: a })
    acquire('dep-10', 'room', { onEvent: vi.fn(), onMembers: b })
    const ch = state.channels[0]!

    // alice on two tabs (two presence keys), bob once, plus an id-less meta.
    presenceSync(ch, { k1: [alice], k2: [alice, { username: 'ghost' }], k3: [bob] })

    expect(a).toHaveBeenLastCalledWith([alice, bob])
    expect(b).toHaveBeenLastCalledWith([alice, bob])
    expect(h.members()).toEqual([alice, bob])
  })

  it('hands a late consumer the roster it missed', async () => {
    const { acquire } = await fresh()
    acquire('dep-11', 'room', { onEvent: vi.fn() })
    presenceSync(state.channels[0]!, { k1: [bob] })

    const late = vi.fn()
    acquire('dep-11', 'room', { onEvent: vi.fn(), onMembers: late })
    expect(late).toHaveBeenCalledWith([bob])
  })

  it('tracks only once SUBSCRIBED, and re-tracks on a rejoin', async () => {
    vi.useFakeTimers()
    const { acquire } = await fresh()
    const h = acquire('dep-12', 'room', { onEvent: vi.fn() })
    const first = state.channels[0]!

    h.track(alice)
    expect(first.track).not.toHaveBeenCalled()
    joined(first)
    expect(first.track).toHaveBeenCalledWith(alice)

    // The socket drops and the backoff rebinds a fresh channel: the claim
    // survives and the new socket presents the viewer again.
    first.statusCb!('CLOSED')
    await vi.advanceTimersByTimeAsync(2_000)
    const second = state.channels[1]!
    expect(second).toBeDefined()
    joined(second)
    expect(second.track).toHaveBeenCalledWith(alice)
  })

  it("one copy's untrack or release never withdraws another copy's presence", async () => {
    const { acquire } = await fresh()
    const h1 = acquire('dep-13', 'room', { onEvent: vi.fn() })
    const h2 = acquire('dep-13', 'room', { onEvent: vi.fn() })
    const ch = state.channels[0]!
    joined(ch)

    h1.track(alice)
    h2.track(alice)
    h1.untrack()
    expect(ch.untrack).not.toHaveBeenCalled()

    h2.release()
    expect(ch.untrack).toHaveBeenCalledTimes(1)

    // Untracking with no claim of its own is a no-op.
    h1.untrack()
    expect(ch.untrack).toHaveBeenCalledTimes(1)
  })

  it("ignores a dead channel's late presence events (generation guard)", async () => {
    const { acquire } = await fresh()
    const onMembers = vi.fn()
    const h = acquire('dep-14', 'room', { onEvent: vi.fn(), onMembers })
    const old = state.channels[0]!
    h.release()
    acquire('dep-14', 'room', { onEvent: vi.fn(), onMembers })

    presenceSync(old, { k1: [alice] })
    expect(onMembers).not.toHaveBeenCalled()
  })
})

describe('onJoined', () => {
  it('reports the join, a refusal, and tells a late consumer the socket is already up', async () => {
    const { acquire } = await fresh()
    const first: boolean[] = []
    acquire('dep-1', '_rows', { onEvent: () => {}, onJoined: (j) => first.push(j) })
    const ch = state.channels[0]!
    expect(first).toEqual([])
    // RLS refused the socket: not live, and the usual backoff keeps trying.
    ch.statusCb!('CHANNEL_ERROR')
    expect(first).toEqual([false])
    joined(ch)
    expect(first).toEqual([false, true])

    const late: boolean[] = []
    acquire('dep-1', '_rows', { onEvent: () => {}, onJoined: (j) => late.push(j) })
    expect(late).toEqual([true])
  })
})
