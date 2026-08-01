// The server → client half of Links: a bot's emit() lands as a row, Realtime
// pushes it here, and this fans it out on the widget bus (or into the alert
// inbox, by `delivery`). Two failure modes it exists to prevent, both silent:
// a channel that dies while the tab is backgrounded and never comes back — every
// bus-driven widget just stops reacting — and a channel left filtered on the
// PREVIOUS account after a switch.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBotSignals } from '~/composables/bots/useBotSignals'

const { onWake } = vi.hoisted(() => ({
  // Returns its unbind, the way the real one does — stop() has to call it.
  onWake: vi.fn<(cb: () => void) => () => void>(() => vi.fn())
}))
// The wake bus has its own suite; here it is a handle, so a case can thaw the tab.
vi.mock('~/sync/wake', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/wake')>()),
  onWake
}))

interface Binding { table: string, filter: string, handler: (p: unknown) => void }

interface FakeChannel {
  topic: string
  bindings: Binding[]
  state: string
  statusCb: ((s: string) => void) | null
  on: (event: string, opts: { table: string, filter: string }, cb: (p: unknown) => void) => FakeChannel
  subscribe: (cb: (s: string) => void) => FakeChannel
}

const state = {
  channels: [] as FakeChannel[],
  removed: [] as string[]
}

function makeChannel(topic: string): FakeChannel {
  const ch: FakeChannel = {
    topic,
    bindings: [],
    state: 'joining',
    statusCb: null,
    on(_event, opts, cb) {
      ch.bindings.push({ table: opts.table, filter: opts.filter, handler: cb })
      return ch
    },
    subscribe(cb) {
      ch.statusCb = cb
      return ch
    }
  }
  return ch
}

const inertChannel = { on: () => inertChannel, subscribe: () => inertChannel }

const client = {
  channel: vi.fn((topic: string) => {
    if (!topic.startsWith('bot-signals:')) return inertChannel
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
      order: () => chain,
      limit: () => Promise.resolve({ data: [], error: null }),
      gte: () => Promise.resolve({ data: [], count: 0, error: null })
    }
    return chain
  })
}

const busBroadcast = vi.fn<(topic: string, payload: unknown) => void>()
const inboxAdd = vi.fn<(sig: unknown) => void>()

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))
mockNuxtImport('useWidgetBus', () => () => ({ broadcast: busBroadcast }))
mockNuxtImport('useBotInbox', () => () => ({ add: inboxAdd }))

const live = () => state.channels.at(-1)!
/** The postgres_changes binding for a table on the newest channel. */
const bindingFor = (table: string) => live().bindings.find(b => b.table === table)!

function botRow(over: Record<string, unknown> = {}) {
  return {
    id: 's1',
    bot_id: 'bot-1',
    user_id: 'u1',
    topic: 'price',
    delivery: 'bus',
    payload: { symbol: 'BTC' },
    created_at: '2026-08-01T10:00:00.000Z',
    ...over
  }
}
function agentRow(over: Record<string, unknown> = {}) {
  return {
    id: 'g1',
    agent_id: 'agent-1',
    user_id: 'u1',
    topic: 'digest',
    delivery: 'bus',
    payload: { n: 3 },
    created_at: '2026-08-01T11:00:00.000Z',
    ...over
  }
}

describe('useBotSignals', () => {
  beforeEach(() => {
    useBotSignals().stop()
    state.channels = []
    state.removed = []
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    useBotSignals().stop()
    vi.useRealTimers()
  })

  describe('subscription', () => {
    it('binds both signal tables on ONE channel, scoped to the user', () => {
      useBotSignals().start('u1')

      expect(state.channels).toHaveLength(1)
      expect(live().topic).toMatch(/^bot-signals:u1:\d+$/)
      expect(live().bindings.map(b => b.table).sort()).toEqual(['agent_signals', 'bot_signals'])
      for (const b of live().bindings) expect(b.filter).toBe('user_id=eq.u1')
    })

    // The plugin calls start() on every auth tick; an unhydrated id must not open
    // a channel filtered on `undefined`.
    it('does nothing without a user id', () => {
      useBotSignals().start('')
      expect(state.channels).toEqual([])
    })

    it('reuses the channel for the same user', () => {
      const s = useBotSignals()
      s.start('u1')
      s.start('u1')
      expect(state.channels).toHaveLength(1)
    })

    // A switch goes A → B without passing through null; a channel left filtered
    // on A delivers nothing and every bus widget silently stops reacting.
    it('rebinds when the account switches', () => {
      const s = useBotSignals()
      s.start('u1')
      const first = live().topic
      s.start('u2')

      expect(state.channels).toHaveLength(2)
      expect(state.removed).toEqual([first])
      expect(live().bindings[0]!.filter).toBe('user_id=eq.u2')
    })

    it('stop removes the channel', () => {
      const s = useBotSignals()
      s.start('u1')
      const topic = live().topic

      s.stop()
      expect(state.removed).toEqual([topic])
    })
  })

  describe('routing', () => {
    beforeEach(() => useBotSignals().start('u1'))

    it('fans a bus signal out under bot:<id>, merging the payload', () => {
      bindingFor('bot_signals').handler({ new: botRow() })

      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', { topic: 'price', symbol: 'BTC' })
      expect(inboxAdd).not.toHaveBeenCalled()
    })

    it('fans an agent bus signal out under agent:<id>', () => {
      bindingFor('agent_signals').handler({ new: agentRow() })

      expect(busBroadcast).toHaveBeenCalledWith('agent:agent-1', { topic: 'digest', n: 3 })
    })

    // `notify` is the inbox surface; sending it to the bus instead would drop it
    // for anyone whose widgets aren't listening.
    it('sends a notify signal to the inbox instead of the bus', () => {
      bindingFor('bot_signals').handler({ new: botRow({ delivery: 'notify' }) })

      expect(busBroadcast).not.toHaveBeenCalled()
      expect(inboxAdd).toHaveBeenCalledWith({
        id: 's1',
        botId: 'bot-1',
        topic: 'price',
        payload: { symbol: 'BTC' },
        createdAt: new Date('2026-08-01T10:00:00.000Z').getTime()
      })
    })

    it('tags an agent notify signal with its source', () => {
      bindingFor('agent_signals').handler({ new: agentRow({ delivery: 'notify' }) })

      expect(inboxAdd).toHaveBeenCalledWith(expect.objectContaining({
        botId: 'agent-1',
        source: 'agent',
        topic: 'digest'
      }))
    })

    // Anything that is not explicitly 'bus' is a notification — a row written by
    // an older executor with no delivery column must still reach someone.
    it('treats an unknown delivery as notify', () => {
      bindingFor('bot_signals').handler({ new: botRow({ delivery: null }) })
      expect(inboxAdd).toHaveBeenCalled()
      expect(busBroadcast).not.toHaveBeenCalled()
    })

    it('tolerates a signal with no payload', () => {
      bindingFor('bot_signals').handler({ new: botRow({ payload: null }) })
      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', { topic: 'price' })
    })
  })

  describe('survival', () => {
    // A bare .subscribe() meant a channel that errored stayed dead for the rest
    // of the session.
    it('resubscribes after a channel error, with a growing backoff', () => {
      const s = useBotSignals()
      s.start('u1')

      live().statusCb!('CHANNEL_ERROR')
      expect(state.channels).toHaveLength(1) // not yet — it is scheduled
      vi.advanceTimersByTime(2_000)
      expect(state.channels).toHaveLength(2)

      live().statusCb!('CHANNEL_ERROR')
      vi.advanceTimersByTime(2_000)
      expect(state.channels).toHaveLength(2) // second retry waits longer
      vi.advanceTimersByTime(3_000)
      expect(state.channels).toHaveLength(3)
    })

    it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])('recovers from %s', (status) => {
      const s = useBotSignals()
      s.start('u1')

      live().statusCb!(status)
      vi.advanceTimersByTime(2_000)
      expect(state.channels).toHaveLength(2)
    })

    it('resets the backoff once a rejoin succeeds', () => {
      const s = useBotSignals()
      s.start('u1')

      live().statusCb!('CHANNEL_ERROR')
      vi.advanceTimersByTime(2_000)
      live().statusCb!('SUBSCRIBED')

      // Back to the first (shortest) delay rather than the second.
      live().statusCb!('CHANNEL_ERROR')
      vi.advanceTimersByTime(2_000)
      expect(state.channels).toHaveLength(3)
    })

    // The final CLOSED a REMOVED channel receives must not tear down its healthy
    // replacement — the generation guard.
    it('ignores a status from a channel that was already replaced', () => {
      const s = useBotSignals()
      s.start('u1')
      const stale = live()

      s.start('u2')
      const healthy = live()

      stale.statusCb!('CLOSED')
      vi.advanceTimersByTime(60_000)

      expect(state.channels).toHaveLength(2)
      expect(live()).toBe(healthy)
    })

    it('does not resubscribe after stop', () => {
      const s = useBotSignals()
      s.start('u1')
      const ch = live()

      ch.statusCb!('CHANNEL_ERROR')
      s.stop()
      vi.advanceTimersByTime(60_000)

      expect(state.channels).toHaveLength(1)
    })

    describe('wake', () => {
      const wakeNow = () => {
        const cb = onWake.mock.calls.at(-1)?.[0] as (() => void) | undefined
        cb?.()
      }

      it('rejoins immediately when a dead channel thaws', () => {
        const s = useBotSignals()
        s.start('u1')
        live().state = 'closed'

        wakeNow()

        expect(state.channels).toHaveLength(2)
      })

      // A healthy socket must not be churned every time the screen comes back.
      it.each(['joined', 'joining'])('leaves a %s channel alone', (chState) => {
        const s = useBotSignals()
        s.start('u1')
        live().state = chState

        wakeNow()

        expect(state.channels).toHaveLength(1)
      })

      // Waking should not have to wait out a pending backoff timer.
      it('cancels a pending backoff and rejoins now', () => {
        const s = useBotSignals()
        s.start('u1')
        live().statusCb!('CHANNEL_ERROR')
        live().state = 'closed'

        wakeNow()
        expect(state.channels).toHaveLength(2)

        // The cancelled timer must not fire a second rejoin behind it.
        vi.advanceTimersByTime(60_000)
        expect(state.channels).toHaveLength(2)
      })

      // A tab that signed out must not keep a wake listener alive that would
      // reopen a channel for the account that just left.
      it('unbinds the wake listener on stop', () => {
        const s = useBotSignals()
        s.start('u1')
        const unbind = onWake.mock.results.at(-1)!.value as () => void

        s.stop()
        expect(unbind).toHaveBeenCalled()
      })

      it('replaces the wake listener rather than stacking one per start', () => {
        const s = useBotSignals()
        s.start('u1')
        const first = onWake.mock.results.at(-1)!.value as () => void

        s.start('u2')
        expect(first).toHaveBeenCalled()
        expect(onWake).toHaveBeenCalledTimes(2)
      })
    })
  })
})
