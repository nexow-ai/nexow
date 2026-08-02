// The alert inbox: where a `notify`-delivery signal lands. It draws from TWO
// tables — bots and agents — and has to present them as one time-ordered stream,
// which is the part that breaks quietly: concatenating without re-sorting shows
// every agent alert below every bot alert regardless of when they fired, and an
// un-capped list grows without bound in a tab left open for days.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBotInbox, type InboxSignal } from '~/composables/bots/useBotInbox'

interface SignalRow {
  id: string
  topic: string
  payload: unknown
  created_at: string
  bot_id?: string
  agent_id?: string
}

const state = {
  bots: [] as SignalRow[],
  agents: [] as SignalRow[],
  botsData: true,
  agentsData: true,
  /** { table, delivery, limit } per query, in order. */
  queries: [] as Array<{ table: string, delivery: string, limit: number }>
}

/** Subscribes to nothing: the plugins that reach for a channel are not under test. */
const inertChannel: Record<string, () => unknown> = {}
inertChannel.on = () => inertChannel
inertChannel.subscribe = () => inertChannel
inertChannel.track = () => Promise.resolve('ok')
inertChannel.unsubscribe = () => Promise.resolve('ok')

const client = {
  from: vi.fn((table: string) => {
    const q = { table, delivery: '', limit: 0 }
    const chain = {
      select: () => chain,
      eq: (_col: string, value: string) => {
        q.delivery = value
        return chain
      },
      order: () => chain,
      limit: (n: number) => {
        q.limit = n
        state.queries.push(q)
        const isBots = table === 'bot_signals'
        const has = isBots ? state.botsData : state.agentsData
        return Promise.resolve({
          data: has ? (isBots ? state.bots : state.agents) : null,
          error: has ? null : { message: 'nope' }
        })
      }
    }
    return chain
  }),
  // A signed-in `useSupabaseUser` wakes the app's own client plugins — auth re-seals
  // the session, the devices plugin opens a presence channel. Neither is under test
  // here, but a client stub they can't call throws outside any test, and the file
  // goes red with every test in it passing.
  auth: { getSession: vi.fn(async () => ({ data: { session: null }, error: null })) },
  channel: vi.fn(() => inertChannel),
  removeChannel: vi.fn()
}

const user = ref<{ sub: string } | null>({ sub: 'u1' })

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => user)
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

const at = (iso: string) => new Date(iso).getTime()

function botRow(over: Partial<SignalRow> = {}): SignalRow {
  return { id: 'b1', bot_id: 'bot-1', topic: 'price', payload: { p: 1 }, created_at: '2026-08-01T10:00:00.000Z', ...over }
}
function agentRow(over: Partial<SignalRow> = {}): SignalRow {
  return { id: 'g1', agent_id: 'agent-1', topic: 'digest', payload: { d: 2 }, created_at: '2026-08-01T11:00:00.000Z', ...over }
}
function signal(over: Partial<InboxSignal> = {}): InboxSignal {
  return { id: 's1', botId: 'bot-1', topic: 't', payload: {}, createdAt: 1, ...over }
}

describe('useBotInbox', () => {
  beforeEach(() => {
    const inbox = useBotInbox()
    inbox.signals.value = []
    inbox.loaded.value = false
    inbox.lastSeen.value = 0
    state.bots = []
    state.agents = []
    state.botsData = true
    state.agentsData = true
    state.queries = []
    user.value = { sub: 'u1' }
    localStorage.removeItem('nexow-inbox-seen')
    vi.clearAllMocks()
  })

  describe('loading', () => {
    // Bus-delivery signals go to widgets, never here — the inbox is the `notify`
    // surface, and asking for everything would fill it with widget traffic.
    it('asks both tables for notify signals only, capped', async () => {
      await useBotInbox().load()

      expect(state.queries).toEqual([
        { table: 'bot_signals', delivery: 'notify', limit: 100 },
        { table: 'agent_signals', delivery: 'notify', limit: 100 }
      ])
    })

    it('marks bot and agent signals with their source', async () => {
      state.bots = [botRow()]
      state.agents = [agentRow()]
      const inbox = useBotInbox()

      await inbox.load()

      expect(inbox.signals.value).toEqual([
        { id: 'g1', botId: 'agent-1', source: 'agent', topic: 'digest', payload: { d: 2 }, createdAt: at('2026-08-01T11:00:00.000Z') },
        { id: 'b1', botId: 'bot-1', topic: 'price', payload: { p: 1 }, createdAt: at('2026-08-01T10:00:00.000Z') }
      ])
      expect(inbox.loaded.value).toBe(true)
    })

    // The two queries come back as separate lists; merging without re-sorting
    // would file every agent alert under every bot alert.
    it('interleaves the two sources newest first', async () => {
      state.bots = [
        botRow({ id: 'b-new', created_at: '2026-08-01T12:00:00.000Z' }),
        botRow({ id: 'b-old', created_at: '2026-08-01T08:00:00.000Z' })
      ]
      state.agents = [agentRow({ id: 'g-mid', created_at: '2026-08-01T10:00:00.000Z' })]
      const inbox = useBotInbox()

      await inbox.load()

      expect(inbox.signals.value.map(s => s.id)).toEqual(['b-new', 'g-mid', 'b-old'])
    })

    it('keeps at most 200 entries', async () => {
      state.bots = Array.from({ length: 150 }, (_, i) =>
        botRow({ id: `b${i}`, created_at: new Date(2_000_000_000_000 - i * 1000).toISOString() }))
      state.agents = Array.from({ length: 150 }, (_, i) =>
        agentRow({ id: `g${i}`, created_at: new Date(1_900_000_000_000 - i * 1000).toISOString() }))
      const inbox = useBotInbox()

      await inbox.load()

      expect(inbox.signals.value).toHaveLength(200)
      // The cap keeps the NEWEST, so the oldest agent rows are what fell off.
      expect(inbox.signals.value[0]!.id).toBe('b0')
    })

    it('defaults a null payload to an empty object', async () => {
      state.bots = [botRow({ payload: null })]
      const inbox = useBotInbox()

      await inbox.load()
      expect(inbox.signals.value[0]!.payload).toEqual({})
    })

    // Signed out there is no inbox to show — and no query to make.
    it('empties the inbox when signed out, without querying', async () => {
      const inbox = useBotInbox()
      inbox.signals.value = [signal()]
      user.value = null

      await inbox.load()

      expect(inbox.signals.value).toEqual([])
      expect(inbox.loaded.value).toBe(true)
      expect(state.queries).toEqual([])
    })

    // One table failing must not blank the other's alerts.
    it('still shows the source that answered when the other errors', async () => {
      state.agents = [agentRow()]
      state.botsData = false
      const inbox = useBotInbox()

      await inbox.load()

      expect(inbox.signals.value.map(s => s.id)).toEqual(['g1'])
    })

    it('leaves the list alone when both queries fail', async () => {
      const inbox = useBotInbox()
      inbox.signals.value = [signal({ id: 'kept' })]
      state.botsData = false
      state.agentsData = false

      await inbox.load()

      expect(inbox.signals.value.map(s => s.id)).toEqual(['kept'])
      expect(inbox.loaded.value).toBe(true)
    })
  })

  describe('live arrivals', () => {
    it('prepends a live signal', () => {
      const inbox = useBotInbox()
      inbox.signals.value = [signal({ id: 'old', createdAt: 1 })]

      inbox.add(signal({ id: 'new', createdAt: 2 }))

      expect(inbox.signals.value.map(s => s.id)).toEqual(['new', 'old'])
    })

    // The bridge can deliver a row the initial load already fetched.
    it('ignores a duplicate id', () => {
      const inbox = useBotInbox()
      inbox.add(signal({ id: 's1' }))
      inbox.add(signal({ id: 's1', topic: 'changed' }))

      expect(inbox.signals.value).toHaveLength(1)
      expect(inbox.signals.value[0]!.topic).toBe('t')
    })

    it('caps a long-running tab at 200', () => {
      const inbox = useBotInbox()
      inbox.signals.value = Array.from({ length: 200 }, (_, i) => signal({ id: `s${i}` }))

      inbox.add(signal({ id: 'newest' }))

      expect(inbox.signals.value).toHaveLength(200)
      expect(inbox.signals.value[0]!.id).toBe('newest')
      expect(inbox.signals.value.some(s => s.id === 's199')).toBe(false)
    })
  })

  describe('unread', () => {
    it('counts only what arrived after the last visit', () => {
      const inbox = useBotInbox()
      inbox.lastSeen.value = 100
      inbox.signals.value = [
        signal({ id: 'a', createdAt: 150 }),
        signal({ id: 'b', createdAt: 100 }),
        signal({ id: 'c', createdAt: 50 })
      ]

      expect(inbox.unread.value).toBe(1)
    })

    it('counts everything on a first visit', () => {
      const inbox = useBotInbox()
      inbox.signals.value = [signal({ id: 'a', createdAt: 5 }), signal({ id: 'b', createdAt: 6 })]
      expect(inbox.unread.value).toBe(2)
    })

    it('markSeen clears the badge and survives a reload', () => {
      const inbox = useBotInbox()
      inbox.signals.value = [signal({ id: 'a', createdAt: Date.now() - 1000 })]
      expect(inbox.unread.value).toBe(1)

      inbox.markSeen()

      expect(inbox.unread.value).toBe(0)
      expect(Number(localStorage.getItem('nexow-inbox-seen'))).toBe(inbox.lastSeen.value)
    })

    // A signal that arrives after markSeen is unread again.
    it('goes unread again on the next arrival', () => {
      const inbox = useBotInbox()
      inbox.markSeen()
      inbox.add(signal({ id: 'later', createdAt: Date.now() + 1000 }))

      expect(inbox.unread.value).toBe(1)
    })
  })

  it('shares one inbox between the realtime bridge and the UI', () => {
    useBotInbox().add(signal({ id: 'shared' }))
    expect(useBotInbox().signals.value.some(s => s.id === 'shared')).toBe(true)
  })
})
