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
  statusCb: StatusCb | null
  on: (type: string, opts: Record<string, unknown>, cb: unknown) => FakeChannel
  subscribe: (cb: StatusCb) => FakeChannel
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
    statusCb: null,
    on(type, _opts, cb) {
      if (type === 'broadcast') ch.bc.push(cb as BroadcastHandler)
      else throw new Error(`unexpected listener kind ${type}`)
      return ch
    },
    subscribe(cb) {
      ch.statusCb = cb
      return ch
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
