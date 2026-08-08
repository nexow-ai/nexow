// The marketplace activity stream: one append-only table read three ways — globally
// (Discover), per person (their profile), per widget lineage (its public page).
//
// These cover the scoping, the mapping and the live tail. The SQL half — that publish
// and install actually WRITE these rows, with a fork recorded as a fork — is verified
// against a real Postgres when migration 0098 is applied.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMarketplaceActivity, __resetMarketplaceActivityBus } from '~/composables/marketplace/useMarketplaceActivity'

const { state } = vi.hoisted(() => ({
  state: {
    rows: [] as Record<string, unknown>[],
    filters: [] as Array<[string, string]>,
    insertHandler: null as null | ((payload: { new: Record<string, unknown> }) => void)
  }
}))

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    kind: 'published',
    asset_id: 'a1',
    lineage_id: 'lin-1',
    actor_id: 'alice-id',
    actor_username: 'alice',
    title: 'BTC Chart',
    kind_of: 'widget',
    origin_username: '',
    created_at: '2026-07-30T10:00:00Z',
    ...over
  }
}

const channelMock = {
  on: vi.fn((_event: string, _opts: unknown, cb?: (p: { new: Record<string, unknown> }) => void) => {
    state.insertHandler = cb ?? null
    return channelMock
  }),
  subscribe: vi.fn(() => channelMock)
}

/** A PostgREST builder is THENABLE, not a promise: `.limit()` still returns the
 *  builder, so `.eq()` may follow it. Mocking limit as a bare promise made every
 *  scoped query throw — which the composable then swallowed into an empty feed. */
function query() {
  const chain: Record<string, unknown> = {
    select: () => chain,
    order: () => chain,
    limit: () => chain,
    eq: (column: string, value: string) => {
      state.filters.push([column, value])
      return chain
    },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: state.rows, error: null }).then(...args)
  }
  return chain
}

const client = {
  from: vi.fn(() => query()),
  channel: vi.fn(() => channelMock),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

beforeEach(() => {
  state.rows = [row()]
  state.filters = []
  state.insertHandler = null
  __resetMarketplaceActivityBus()
  vi.clearAllMocks()
})

describe('useMarketplaceActivity', () => {
  it('maps a row into an event, naming both sides of a fork', async () => {
    state.rows = [row({ kind: 'forked', actor_username: 'bob', origin_username: 'alice' })]
    const feed = useMarketplaceActivity()
    await feed.load()

    expect(feed.events.value[0]).toMatchObject({
      kind: 'forked',
      actorUsername: 'bob',
      originUsername: 'alice',
      assetKind: 'widget',
      lineageId: 'lin-1'
    })
  })

  // The stream is public data; a stale or hostile row must degrade, not break a feed.
  it('falls back to published for an unrecognised kind', async () => {
    state.rows = [row({ kind: 'nonsense' })]
    const feed = useMarketplaceActivity()
    await feed.load()
    expect(feed.events.value[0]!.kind).toBe('published')
  })

  it('scopes the query to one person, or one lineage, or neither', async () => {
    await useMarketplaceActivity(() => ({ actorId: 'alice-id' })).load()
    expect(state.filters).toContainEqual(['actor_id', 'alice-id'])

    state.filters = []
    await useMarketplaceActivity(() => ({ lineageId: 'lin-9' })).load()
    expect(state.filters).toContainEqual(['lineage_id', 'lin-9'])

    state.filters = []
    await useMarketplaceActivity().load()
    expect(state.filters).toEqual([])
  })

  describe('live tail', () => {
    it('puts a new event at the top', async () => {
      const feed = useMarketplaceActivity()
      await feed.load()
      feed.start()

      state.insertHandler?.({ new: row({ id: 'e2', title: 'Weather Board' }) })
      expect(feed.events.value.map((e) => e.id)).toEqual(['e2', 'e1'])
    })

    // ONE subscription serves every scope, so a scoped feed has to reject what isn't
    // its business rather than quietly showing the whole marketplace.
    it('ignores an event outside the feed’s scope', async () => {
      const feed = useMarketplaceActivity(() => ({ actorId: 'alice-id' }))
      await feed.load()
      feed.start()

      state.insertHandler?.({ new: row({ id: 'e2', actor_id: 'bob-id' }) })
      expect(feed.events.value.map((e) => e.id)).toEqual(['e1'])

      state.insertHandler?.({ new: row({ id: 'e3', actor_id: 'alice-id' }) })
      expect(feed.events.value.map((e) => e.id)).toEqual(['e3', 'e1'])
    })

    // A realtime echo racing the initial load must not double a row.
    it('never shows the same event twice', async () => {
      const feed = useMarketplaceActivity()
      await feed.load()
      feed.start()

      state.insertHandler?.({ new: row({ id: 'e1' }) })
      expect(feed.events.value).toHaveLength(1)
    })

    it('caps the list so a busy marketplace cannot grow it without bound', async () => {
      state.rows = []
      const feed = useMarketplaceActivity()
      await feed.load()
      feed.start()

      for (let i = 0; i < 80; i++) state.insertHandler?.({ new: row({ id: `e${i}` }) })
      expect(feed.events.value.length).toBeLessThanOrEqual(60)
      // Newest survives; the tail is what gets dropped.
      expect(feed.events.value[0]!.id).toBe('e79')
    })

    // Discover + AssetPage mount two feeds at once. They must share ONE channel —
    // a second .channel().on() after subscribe() throws in @supabase/realtime-js.
    it('shares one realtime channel across concurrent feeds', async () => {
      const discover = useMarketplaceActivity()
      const lineage = useMarketplaceActivity(() => ({ lineageId: 'lin-1' }))
      discover.start()
      lineage.start()

      expect(client.channel).toHaveBeenCalledTimes(1)
      expect(channelMock.on).toHaveBeenCalledTimes(1)
      expect(channelMock.subscribe).toHaveBeenCalledTimes(1)

      state.insertHandler?.({ new: row({ id: 'e2', lineage_id: 'lin-1', title: 'Shared' }) })
      expect(discover.events.value.map((e) => e.id)).toContain('e2')
      expect(lineage.events.value.map((e) => e.id)).toContain('e2')

      discover.stop()
      expect(client.removeChannel).not.toHaveBeenCalled()
      lineage.stop()
      expect(client.removeChannel).toHaveBeenCalledTimes(1)
    })
  })
})
