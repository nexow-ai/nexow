// The server → client half of Wires: a backend's ctx.emit() lands as a row in
// widget_app_signals, Realtime pushes it here, and this fans it out on the widget
// bus under the row's topic verbatim. The legacy bot_signals / agent_signals
// tables ride the same channel for one release (their `bus` rows only — the alert
// inbox is gone, `notify` now lands in Account → Notices). Two failure modes it
// exists to prevent, both silent: a channel that dies while the tab is
// backgrounded and never comes back — every bus-driven widget just stops reacting
// — and a channel left filtered on the PREVIOUS account after a switch.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAppSignals } from '~/composables/widgets/useAppSignals'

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
    if (!topic.startsWith('app-signals:')) return inertChannel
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

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))
mockNuxtImport('useWidgetBus', () => () => ({ broadcast: busBroadcast }))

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
function appRow(over: Record<string, unknown> = {}) {
  return {
    id: 'w1',
    deployment_id: 'dep-1',
    user_id: 'u1',
    topic: 'bot:bot-1',
    delivery: 'bus',
    payload: { topic: 'price', symbol: 'BTC' },
    created_at: '2026-08-01T12:00:00.000Z',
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

describe('useAppSignals', () => {
  beforeEach(() => {
    useAppSignals().stop()
    state.channels = []
    state.removed = []
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    useAppSignals().stop()
    vi.useRealTimers()
  })

  describe('subscription', () => {
    it('binds all three signal tables on ONE channel, scoped to the user', () => {
      useAppSignals().start('u1')

      expect(state.channels).toHaveLength(1)
      expect(live().topic).toMatch(/^app-signals:u1:\d+$/)
      expect(live().bindings.map(b => b.table).sort()).toEqual(['agent_signals', 'bot_signals', 'widget_app_signals'])
      for (const b of live().bindings) expect(b.filter).toBe('user_id=eq.u1')
    })

    // The plugin calls start() on every auth tick; an unhydrated id must not open
    // a channel filtered on `undefined`.
    it('does nothing without a user id', () => {
      useAppSignals().start('')
      expect(state.channels).toEqual([])
    })

    it('reuses the channel for the same user', () => {
      const s = useAppSignals()
      s.start('u1')
      s.start('u1')
      expect(state.channels).toHaveLength(1)
    })

    // A switch goes A → B without passing through null; a channel left filtered
    // on A delivers nothing and every bus widget silently stops reacting.
    it('rebinds when the account switches', () => {
      const s = useAppSignals()
      s.start('u1')
      const first = live().topic
      s.start('u2')

      expect(state.channels).toHaveLength(2)
      expect(state.removed).toEqual([first])
      expect(live().bindings[0]!.filter).toBe('user_id=eq.u2')
    })

    it('stop removes the channel', () => {
      const s = useAppSignals()
      s.start('u1')
      const topic = live().topic

      s.stop()
      expect(state.removed).toEqual([topic])
    })
  })

  describe('routing', () => {
    beforeEach(() => useAppSignals().start('u1'))

    it('fans a backend signal out under its topic, payload verbatim', () => {
      bindingFor('widget_app_signals').handler({ new: appRow() })

      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', { topic: 'price', symbol: 'BTC' })
    })

    it('does not rename a topic a backend chose', () => {
      bindingFor('widget_app_signals').handler({ new: appRow({ topic: 'prices.tick', payload: { px: 1 } }) })
      expect(busBroadcast).toHaveBeenCalledWith('prices.tick', { px: 1 })
    })

    it('drops a backend row without a topic rather than broadcasting to ""', () => {
      bindingFor('widget_app_signals').handler({ new: appRow({ topic: '' }) })
      expect(busBroadcast).not.toHaveBeenCalled()
    })

    it('tolerates a backend signal with no payload', () => {
      bindingFor('widget_app_signals').handler({ new: appRow({ payload: null }) })
      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', {})
    })

    it('fans a legacy bot bus signal out under bot:<id>, merging the payload', () => {
      bindingFor('bot_signals').handler({ new: botRow() })

      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', { topic: 'price', symbol: 'BTC' })
    })

    it('fans a legacy agent bus signal out under agent:<id>', () => {
      bindingFor('agent_signals').handler({ new: agentRow() })

      expect(busBroadcast).toHaveBeenCalledWith('agent:agent-1', { topic: 'digest', n: 3 })
    })

    // `notify` rows are the alert surface and no longer route through here: the
    // backend's notice lands in Account → Notices as a replicated user_doc.
    it('ignores a legacy notify signal (no inbox any more)', () => {
      bindingFor('bot_signals').handler({ new: botRow({ delivery: 'notify' }) })
      bindingFor('agent_signals').handler({ new: agentRow({ delivery: 'notify' }) })

      expect(busBroadcast).not.toHaveBeenCalled()
    })

    it('treats an unknown legacy delivery as notify (not bus)', () => {
      bindingFor('bot_signals').handler({ new: botRow({ delivery: null }) })
      expect(busBroadcast).not.toHaveBeenCalled()
    })

    it('tolerates a legacy signal with no payload', () => {
      bindingFor('bot_signals').handler({ new: botRow({ payload: null }) })
      expect(busBroadcast).toHaveBeenCalledWith('bot:bot-1', { topic: 'price' })
    })
  })

  describe('survival', () => {
    // A bare .subscribe() meant a channel that errored stayed dead for the rest
    // of the session.
    it('resubscribes after a channel error, with a growing backoff', () => {
      const s = useAppSignals()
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
      const s = useAppSignals()
      s.start('u1')

      live().statusCb!(status)
      vi.advanceTimersByTime(2_000)
      expect(state.channels).toHaveLength(2)
    })

    it('resets the backoff once a rejoin succeeds', () => {
      const s = useAppSignals()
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
      const s = useAppSignals()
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
      const s = useAppSignals()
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
        const s = useAppSignals()
        s.start('u1')
        live().state = 'closed'

        wakeNow()

        expect(state.channels).toHaveLength(2)
      })

      // A healthy socket must not be churned every time the screen comes back.
      it.each(['joined', 'joining'])('leaves a %s channel alone', (chState) => {
        const s = useAppSignals()
        s.start('u1')
        live().state = chState

        wakeNow()

        expect(state.channels).toHaveLength(1)
      })

      // Waking should not have to wait out a pending backoff timer.
      it('cancels a pending backoff and rejoins now', () => {
        const s = useAppSignals()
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
        const s = useAppSignals()
        s.start('u1')
        const unbind = onWake.mock.results.at(-1)!.value as () => void

        s.stop()
        expect(unbind).toHaveBeenCalled()
      })

      it('replaces the wake listener rather than stacking one per start', () => {
        const s = useAppSignals()
        s.start('u1')
        const first = onWake.mock.results.at(-1)!.value as () => void

        s.start('u2')
        expect(first).toHaveBeenCalled()
        expect(onWake).toHaveBeenCalledTimes(2)
      })
    })
  })
})
