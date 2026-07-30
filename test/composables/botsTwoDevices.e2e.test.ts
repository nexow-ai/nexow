// END-TO-END for the bot fleet across devices, minus the network.
//
// useBotsLive.test.ts checks the subscription's shape; this checks the OUTCOME — that
// a change made somewhere else actually shows up in the list this device renders. The
// Supabase double is a real little `bots` table plus a channel registry that
// DISPATCHES postgres_changes to matching subscribers, so the path under test is the
// whole one: peer write → event → coalesced re-read → the useState list the panel and
// Mission Control render from.
//
// The three writers that made this necessary, one case each:
//   * another device editing config (enable/pause, rename, re-schedule),
//   * another device deleting a bot,
//   * the server executor, which OWNS state/last_status/last_run_at/next_run_at and
//     never had a way to tell any client it had advanced them.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBots } from '~/composables/bots/useBots'
import { triggerWake } from '~/sync/wake'

const USER = 'user-fleet'

interface BotRowShape {
  id: string
  user_id: string
  title: string
  kind: string
  spec: Record<string, unknown>
  schedule: string
  enabled: boolean
  delivery: string[]
  state: Record<string, unknown>
  last_status: string | null
  last_run_at: string | null
  next_run_at: string
  created_at: string
}

type ChangeHandler = (payload: { eventType: string, new?: unknown, old?: unknown }) => void

const { table, subscribers } = vi.hoisted(() => ({
  table: new Map<string, unknown>(),
  subscribers: [] as { filter: string, handler: ChangeHandler }[]
}))

function bot(id: string, over: Partial<BotRowShape> = {}): BotRowShape {
  return {
    id,
    user_id: USER,
    title: `bot ${id}`,
    kind: 'processor',
    spec: {},
    schedule: '15m',
    enabled: false,
    delivery: ['notify'],
    state: {},
    last_status: null,
    last_run_at: null,
    next_run_at: '2026-07-29T00:00:00.000Z',
    created_at: '2026-07-29T00:00:00.000Z',
    ...over
  }
}

/**
 * A write by SOMEONE ELSE — the account's other device, or the executor's service-role
 * update — followed by the postgres_changes fan-out the server would perform. DELETE
 * carries the old row, which is what migration 0084's REPLICA IDENTITY FULL buys.
 */
function peerWrite(row: BotRowShape, eventType: 'INSERT' | 'UPDATE' = 'INSERT'): void {
  table.set(row.id, row)
  dispatch(eventType, row)
}

function peerDelete(id: string): void {
  const old = table.get(id) as BotRowShape | undefined
  table.delete(id)
  if (old) dispatch('DELETE', old)
}

function dispatch(eventType: string, row: BotRowShape): void {
  for (const s of subscribers) {
    // The server only delivers what the subscription's filter matches.
    if (s.filter !== `user_id=eq.${row.user_id}`) continue
    s.handler({ eventType, new: eventType === 'DELETE' ? undefined : row, old: row })
  }
}

const channelMock = {
  on: vi.fn((_event: string, opts: { filter?: string }, handler: ChangeHandler) => {
    subscribers.push({ filter: opts.filter ?? '', handler })
    return channelMock
  }),
  subscribe: vi.fn((cb?: (status: string) => void) => {
    cb?.('SUBSCRIBED')
    return channelMock
  })
}

const client = {
  from: vi.fn(() => {
    const chain = {
      select: () => chain,
      order: () => Promise.resolve({ data: [...table.values()], error: null })
    }
    return chain
  }),
  channel: vi.fn(() => channelMock),
  removeChannel: vi.fn(() => {
    subscribers.length = 0
    return Promise.resolve('ok')
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: USER }))
// Signed out for the auth-lifecycle plugins so only this file drives start()/stop().
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

/** Past the 250ms coalesce window plus the re-read. */
function settle() {
  return new Promise((r) => setTimeout(r, 400))
}

describe('bot fleet convergence between devices', () => {
  beforeEach(async () => {
    const store = useBots()
    store.stop()
    subscribers.length = 0
    table.clear()
    // This device has the panel open: the fleet is loaded, which is what arms the feed.
    table.set('b1', bot('b1', { title: 'Price watcher' }))
    await store.load()
    store.start(USER)
    // SUBSCRIBED fires onResync, which arms a re-read — let it land before a case
    // starts counting queries, or it fires mid-assertion and reads as a stray fetch.
    await settle()
    client.from.mockClear()
  })

  it('a bot created on another device appears here', async () => {
    const { bots } = useBots()
    expect(bots.value.map((b) => b.id)).toEqual(['b1'])

    peerWrite(bot('b2', { title: 'Funding alert' }))
    await settle()

    expect(bots.value.map((b) => b.id).sort()).toEqual(['b1', 'b2'])
    expect(bots.value.find((b) => b.id === 'b2')?.title).toBe('Funding alert')
  })

  it('pausing a bot on the laptop stops it rendering as running on the phone', async () => {
    const { bots } = useBots()
    peerWrite(bot('b1', { title: 'Price watcher', enabled: true }), 'UPDATE')
    await settle()
    expect(bots.value.find((b) => b.id === 'b1')?.enabled).toBe(true)

    peerWrite(bot('b1', { title: 'Price watcher', enabled: false }), 'UPDATE')
    await settle()
    expect(bots.value.find((b) => b.id === 'b1')?.enabled).toBe(false)
  })

  it('the executor advancing run bookkeeping is visible without a manual reload', async () => {
    const { bots } = useBots()
    // Service-role write: the columns the UI never sets and could never observe.
    peerWrite(
      bot('b1', {
        title: 'Price watcher',
        enabled: true,
        last_status: 'ok',
        last_run_at: '2026-07-29T01:00:00.000Z',
        next_run_at: '2026-07-29T01:15:00.000Z',
        state: { lastPrice: 42 }
      }),
      'UPDATE'
    )
    await settle()

    const row = bots.value.find((b) => b.id === 'b1')
    expect(row?.last_status).toBe('ok')
    expect(row?.last_run_at).toBe('2026-07-29T01:00:00.000Z')
    expect(row?.state).toEqual({ lastPrice: 42 })
  })

  it('a bot deleted elsewhere disappears here', async () => {
    const { bots } = useBots()
    peerWrite(bot('b2'))
    await settle()
    expect(bots.value).toHaveLength(2)

    peerDelete('b2')
    await settle()
    expect(bots.value.map((b) => b.id)).toEqual(['b1'])
  })

  it('a burst of peer writes costs one re-read, and stop() ends the sync', async () => {
    const { bots, stop } = useBots()
    client.from.mockClear()

    peerWrite(bot('b2'))
    peerWrite(bot('b3'))
    peerWrite(bot('b4'))
    await settle()
    expect(client.from).toHaveBeenCalledTimes(1)
    expect(bots.value).toHaveLength(4)

    stop()
    client.from.mockClear()
    peerWrite(bot('b5'))
    await settle()
    // Torn down: no channel, no reads, and the list is whatever the last sync left.
    expect(client.from).not.toHaveBeenCalled()
    expect(bots.value).toHaveLength(4)
  })

  it('a thawed phone re-reads the fleet on wake, with no event to go on', async () => {
    const { bots } = useBots()
    // The socket died silently while the tab was frozen, so the peer's write produced
    // no event this device will EVER receive — realtime replays nothing it missed.
    // Writing straight to the table (no dispatch) is that situation exactly.
    table.set('b7', bot('b7', { title: 'Created while asleep' }))
    triggerWake()
    await settle()

    expect(bots.value.map((b) => b.id).sort()).toEqual(['b1', 'b7'])
  })

  it('ignores another account\'s rows — the subscription filter is the boundary', async () => {
    const { bots } = useBots()
    const foreign = bot('x1', { user_id: 'someone-else' })
    dispatch('INSERT', foreign)
    await settle()
    // No refetch was triggered, so nothing changed here.
    expect(bots.value.map((b) => b.id)).toEqual(['b1'])
  })
})
