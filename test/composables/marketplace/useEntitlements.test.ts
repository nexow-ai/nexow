// "What have I bought?", live — the one subscription the whole app shares.
//
// What this protects:
//
//   * ONE channel for N surfaces. `channel`/`boundUserId` are module-level on
//     purpose: a dozen price-showing cards must not open a dozen websockets. A
//     re-bind for the same user has to be a no-op, and a bind for a DIFFERENT user
//     has to tear the old one down first (otherwise the previous account's stream
//     keeps feeding this one's entitlement set).
//   * The stream is filtered to rows where the caller is the buyer, and listens to
//     '*' rather than UPDATE — a resumed receipt can arrive as an INSERT that is
//     already settled, and watching only updates would miss it.
//   * Only `paid` rows with a root count, entitlement is remembered per LINEAGE
//     root, and `rev` bumps on every settlement (including a repeat) so surfaces
//     watching "something changed" re-ask the server.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useEntitlements } from '~/composables/marketplace/useEntitlements'

type OrderRow = { status?: string; root_id?: string } | null
type PgHandler = (payload: { new: OrderRow }) => void

interface FakeChannel {
  name: string
  on: (event: string, filter: Record<string, unknown>, handler: PgHandler) => FakeChannel
  subscribe: () => FakeChannel
}

const bus = {
  created: [] as string[],
  filters: [] as Record<string, unknown>[],
  handlers: [] as PgHandler[],
  removed: [] as string[],
  subscribed: 0
}

// Other app-wide composables subscribe on this same client when the signed-in id
// changes (agent deployments, for one), so the bookkeeping is scoped by channel
// name — otherwise their channels land in these assertions.
const MARKET = 'market-entitlements:'

const client = {
  from: vi.fn((_table: string) => {
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.order = self
    api.limit = self
    api.maybeSingle = async () => ({ data: null, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
    return api
  }),
  channel: vi.fn((name: string): FakeChannel => {
    const mine = name.startsWith(MARKET)
    if (mine) bus.created.push(name)
    const ch: FakeChannel = {
      name,
      on: (_event: string, filter: Record<string, unknown>, handler: PgHandler) => {
        if (mine) {
          bus.filters.push(filter)
          bus.handlers.push(handler)
        }
        return ch
      },
      subscribe: () => {
        if (mine) bus.subscribed++
        return ch
      }
    }
    return ch
  }),
  removeChannel: vi.fn((ch: FakeChannel) => {
    if (String(ch?.name ?? '').startsWith(MARKET)) bus.removed.push(ch.name)
  }),
  // The app's auth plugin reads this on boot; a client without it throws into an
  // unrelated watcher and buries the real output.
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

const auth = {
  userId: ref<string | null>('buyer-1'),
  isAuthenticated: ref(true),
  profile: ref<Record<string, unknown> | null>(null)
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)

/** The newest postgres_changes handler — what the realtime stream would call. */
function emit(row: OrderRow) {
  bus.handlers.at(-1)!({ new: row })
}

describe('useEntitlements', () => {
  beforeEach(() => {
    const e = useEntitlements()
    e.unbind()
    e.paidRoots.value = []
    e.rev.value = 0
    bus.created = []
    bus.filters = []
    bus.handlers = []
    bus.removed = []
    bus.subscribed = 0
    client.channel.mockClear()
    client.removeChannel.mockClear()
    auth.userId.value = 'buyer-1'
  })

  it('subscribes once per account, to that buyer’s orders only', () => {
    useEntitlements().bind()

    expect(bus.created).toEqual(['market-entitlements:buyer-1'])
    expect(bus.subscribed).toBe(1)
    expect(bus.filters[0]).toMatchObject({
      event: '*',
      schema: 'public',
      table: 'marketplace_orders',
      filter: 'buyer_id=eq.buyer-1'
    })
  })

  // A dozen cards on screen must not become a dozen websockets.
  it('re-binding for the same account opens no second channel', () => {
    useEntitlements().bind()
    useEntitlements().bind()
    useEntitlements().bind()

    expect(bus.created).toHaveLength(1)
    expect(bus.removed).toHaveLength(0)
  })

  it('binding as a different account tears the previous stream down first', () => {
    const e = useEntitlements()
    e.bind()
    auth.userId.value = 'buyer-2'
    e.bind()

    expect(bus.removed).toEqual(['market-entitlements:buyer-1'])
    expect(bus.created).toEqual(['market-entitlements:buyer-1', 'market-entitlements:buyer-2'])
  })

  it('signing out unbinds and subscribes to nothing', () => {
    const e = useEntitlements()
    e.bind()
    auth.userId.value = null
    e.bind()

    expect(bus.removed).toEqual(['market-entitlements:buyer-1'])
    expect(bus.created).toHaveLength(1)
  })

  it('a settled order unlocks its lineage root and bumps the revision', () => {
    const e = useEntitlements()
    e.bind()
    emit({ status: 'paid', root_id: 'root-a' })

    expect(e.paidRoots.value).toEqual(['root-a'])
    expect(e.owns('root-a')).toBe(true)
    expect(e.rev.value).toBe(1)
  })

  it('ignores orders that are not settled, and settled ones with no lineage', () => {
    const e = useEntitlements()
    e.bind()
    emit({ status: 'pending', root_id: 'root-a' })
    emit({ status: 'rejected', root_id: 'root-a' })
    emit({ status: 'paid' })
    emit(null)

    expect(e.paidRoots.value).toEqual([])
    expect(e.rev.value).toBe(0)
  })

  // The root is recorded once, but a repeat settlement still says "something
  // changed" — surfaces re-ask the server, which stays the authority.
  it('does not duplicate a root, but still announces the change', () => {
    const e = useEntitlements()
    e.bind()
    emit({ status: 'paid', root_id: 'root-a' })
    emit({ status: 'paid', root_id: 'root-a' })

    expect(e.paidRoots.value).toEqual(['root-a'])
    expect(e.rev.value).toBe(2)
  })

  it('owns() is false for anything unseen, and for no lineage at all', () => {
    const e = useEntitlements()
    expect(e.owns('root-a')).toBe(false)
    expect(e.owns(null)).toBe(false)
    expect(e.owns(undefined)).toBe(false)
    expect(e.owns('')).toBe(false)
  })

  // The tab that did the paying should not wait for its own settlement to travel
  // back through realtime before the catalogue behind it stops offering to sell it.
  it('markPaid records a purchase settled in this tab', () => {
    const e = useEntitlements()
    e.markPaid('root-b')
    expect(e.owns('root-b')).toBe(true)
    expect(e.rev.value).toBe(1)

    e.markPaid('root-b')
    expect(e.paidRoots.value).toEqual(['root-b'])
    expect(e.rev.value).toBe(2)

    e.markPaid('')
    expect(e.paidRoots.value).toEqual(['root-b'])
    expect(e.rev.value).toBe(2)
  })

  it('the entitlement set is shared, not per-instance', () => {
    useEntitlements().markPaid('root-c')
    expect(useEntitlements().owns('root-c')).toBe(true)
  })

  it('unbind is safe when nothing was ever bound', () => {
    const e = useEntitlements()
    e.unbind()
    e.unbind()
    expect(client.removeChannel).not.toHaveBeenCalled()
  })
})
