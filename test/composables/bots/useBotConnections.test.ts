// useBotConnections — the client mirror of the Tier-2 cloud credential store.
//
// What this protects:
//  * a signed-out load must publish the empty list WITHOUT hitting PostgREST (an
//    unhydrated identity is the classic `user_id=eq.undefined` 400),
//  * the snake_case → camelCase mapping the whole Bots UI reads, newest first,
//  * that STORING credentials goes through the server route and never a direct
//    insert — the secret columns are encrypted server-side and never read back,
//  * that a failed read leaves the previous mirror in place (a blank list would
//    read as "you have no cloud brokers" and invite a re-entry of the secrets),
//  * that a failed delete throws instead of optimistically dropping a live row.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBotConnections } from '~/composables/bots/useBotConnections'

const userRef = ref<{ id: string } | null>(null)

const state = {
  rows: null as Array<Record<string, unknown>> | null,
  deleteError: null as { message: string } | null,
  tables: [] as string[],
  selects: [] as string[],
  orders: [] as Array<{ column: string, ascending?: boolean }>,
  deletes: [] as Array<{ column: string, value: unknown }>
}

const client = {
  from: vi.fn((table: string) => {
    state.tables.push(table)
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = (columns: string) => {
      state.selects.push(columns)
      return api
    }
    api.eq = self
    api.in = self
    api.order = (column: string, opts?: { ascending?: boolean }) => {
      state.orders.push({ column, ascending: opts?.ascending })
      return Promise.resolve({ data: state.rows, error: null })
    }
    api.delete = () => ({
      eq: (column: string, value: unknown) => {
        state.deletes.push({ column, value })
        return Promise.resolve({ error: state.deleteError })
      }
    })
    api.maybeSingle = async () => ({ data: null, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: state.rows, error: null }).then(...args)
    return api
  }),
  channel: vi.fn((name: string) => {
    const ch = {
      name,
      on: () => ch,
      subscribe: () => ch
    }
    return ch
  }),
  removeChannel: vi.fn(async () => {}),
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => userRef)
// Signed out for the auth-lifecycle plugins (bots-live, bot-signals,
// agent-deployments) so they never open channels against this file's client mock.
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

// The credential POST is the one thing that must NOT be a Supabase write.
const fetchMock = vi.fn(async (_url: string, _opts?: { method?: string, body?: unknown }) => ({ ok: true }))

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    provider_id: 'binance',
    label: 'Main',
    environment: 'live',
    account_id: 'acct-1',
    created_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

describe('useBotConnections', () => {
  beforeEach(() => {
    const { connections, loaded } = useBotConnections()
    connections.value = []
    loaded.value = false
    userRef.value = { id: 'u1' }
    state.rows = null
    state.deleteError = null
    state.tables = []
    state.selects = []
    state.orders = []
    state.deletes = []
    vi.stubGlobal('$fetch', fetchMock)
    vi.clearAllMocks()
  })

  it('a signed-out load publishes an empty list without querying PostgREST', async () => {
    userRef.value = null
    const { connections, loaded, load } = useBotConnections()
    connections.value = [{
      id: 'stale', providerId: 'binance', label: 'Main', environment: 'live', accountId: null, createdAt: 'x'
    }]

    await load()

    expect(client.from).not.toHaveBeenCalled()
    expect(connections.value).toEqual([])
    expect(loaded.value).toBe(true)
  })

  it('load maps the stored rows to the UI shape, newest first, and never selects a secret column', async () => {
    state.rows = [row('c1'), row('c2', { provider_id: 'kraken', environment: null, account_id: null })]
    const { connections, loaded, load } = useBotConnections()

    await load()

    expect(state.tables).toEqual(['bot_connections'])
    expect(state.orders).toEqual([{ column: 'created_at', ascending: false }])
    // The ciphertext columns must never be requested — the client has no business
    // holding them even in encrypted form.
    expect(state.selects[0]).not.toMatch(/secret|credential|cipher/i)
    expect(connections.value).toEqual([
      { id: 'c1', providerId: 'binance', label: 'Main', environment: 'live', accountId: 'acct-1', createdAt: '2026-07-01T00:00:00Z' },
      { id: 'c2', providerId: 'kraken', label: 'Main', environment: null, accountId: null, createdAt: '2026-07-01T00:00:00Z' }
    ])
    expect(loaded.value).toBe(true)
  })

  it('a failed read keeps the previous mirror rather than blanking it', async () => {
    state.rows = [row('c1')]
    const { connections, loaded, load } = useBotConnections()
    await load()
    expect(connections.value).toHaveLength(1)

    state.rows = null // RLS hiccup / offline: PostgREST answers with no data
    await load()

    expect(connections.value.map((c) => c.id)).toEqual(['c1'])
    expect(loaded.value).toBe(true)
  })

  it('store posts the raw credentials to the server route (never a direct insert) and re-reads', async () => {
    state.rows = [row('new')]
    const { connections, store } = useBotConnections()

    await store({
      providerId: 'binance',
      label: 'Main',
      environment: 'live',
      accountId: 'acct-1',
      credentials: { apiKey: 'k', apiSecret: 's' }
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/bots/connections')
    expect(opts?.method).toBe('POST')
    expect(opts?.body).toMatchObject({ providerId: 'binance', credentials: { apiKey: 'k', apiSecret: 's' } })
    // Re-read afterwards, so the newly stored broker appears without a refresh.
    expect(state.tables).toEqual(['bot_connections'])
    expect(connections.value.map((c) => c.id)).toEqual(['new'])
  })

  it('remove deletes the row by id and prunes the mirror', async () => {
    state.rows = [row('c1'), row('c2')]
    const { connections, load, remove } = useBotConnections()
    await load()

    await remove('c1')

    expect(state.deletes).toEqual([{ column: 'id', value: 'c1' }])
    expect(connections.value.map((c) => c.id)).toEqual(['c2'])
  })

  it('remove throws on a rejected delete and leaves the row in the list', async () => {
    state.rows = [row('c1')]
    const { connections, load, remove } = useBotConnections()
    await load()

    state.deleteError = { message: 'row level security' }
    await expect(remove('c1')).rejects.toThrow('row level security')
    expect(connections.value.map((c) => c.id)).toEqual(['c1'])
  })
})
