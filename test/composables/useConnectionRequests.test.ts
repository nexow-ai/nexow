// useConnectionRequests: the connection-request store behind Community → You →
// Requests and the profile hero's Connect button.
//
// What matters here is the seam with the server: the RPCs are the ONLY writers
// (0091), so the composable's job is to send well-formed arguments, translate
// the RPC's raised message into a typed error the UI can render, and keep the
// two pending lists honest afterwards. Those are what this file pins down.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useConnectionRequests } from '~/composables/community/useConnectionRequests'

interface RequestRow {
  id: string
  requester_id: string
  recipient_id: string
  note: string | null
  contact_email: string | null
  status: string
  created_at: string
  responded_at: string | null
}

const state = {
  requests: [] as RequestRow[],
  profiles: [] as Array<{ id: string, username: string, display_name: string, avatar_url: string | null }>,
  rpcError: null as { message: string } | null,
  rpcCalls: [] as Array<{ fn: string, args: unknown }>,
  selectCalls: 0
}

function reset() {
  state.requests = []
  state.profiles = []
  state.rpcError = null
  state.rpcCalls = []
  state.selectCalls = 0
}

/** Awaitable filter chain that records its eq() filters, so the resolver can
 *  answer "requests where recipient_id = viewer" the way PostgREST would. */
function chain(resolve: (filters: Record<string, unknown>) => { data: unknown, error: unknown }) {
  const filters: Record<string, unknown> = {}
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    in: (column: string, values: unknown) => { filters[column] = values; return links },
    order: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve(resolve(filters)).then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => {
      state.selectCalls++
      return chain((filters) => {
        if (table === 'profiles') {
          const ids = (filters.id ?? []) as string[]
          return { data: state.profiles.filter((p) => ids.includes(p.id)), error: null }
        }
        return {
          data: state.requests.filter((row) =>
            Object.entries(filters).every(([column, value]) => row[column as keyof RequestRow] === value)
          ),
          error: null
        }
      })
    }
  })),
  rpc: vi.fn((fn: string, args: unknown) => {
    state.rpcCalls.push({ fn, args })
    return Promise.resolve(state.rpcError ? { data: null, error: state.rpcError } : { data: 'req-new', error: null })
  }),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: ref('viewer-1'), email: ref('viewer@example.com') }))

function requestRow(over: Partial<RequestRow> = {}): RequestRow {
  return {
    id: 'req-1',
    requester_id: 'stranger-1',
    recipient_id: 'viewer-1',
    note: null,
    contact_email: null,
    status: 'pending',
    created_at: '2026-07-30T10:00:00.000Z',
    responded_at: null,
    ...over
  }
}

describe('useConnectionRequests', () => {
  beforeEach(async () => {
    reset()
    vi.clearAllMocks()
    // The store is a module singleton: clear it between cases so one test's
    // lists can't stand in for another's load.
    await useConnectionRequests().loadAll()
  })

  it('splits the pending rows by direction and attaches the other participant', async () => {
    state.requests = [
      requestRow({ id: 'in-1', requester_id: 'stranger-1', recipient_id: 'viewer-1', note: 'hi there' }),
      requestRow({ id: 'out-1', requester_id: 'viewer-1', recipient_id: 'stranger-2' })
    ]
    state.profiles = [
      { id: 'stranger-1', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'stranger-2', username: 'bob', display_name: 'Bob', avatar_url: null }
    ]

    const store = useConnectionRequests()
    await store.loadAll()

    expect(store.incoming.value).toHaveLength(1)
    expect(store.incoming.value[0]!.id).toBe('in-1')
    expect(store.incoming.value[0]!.note).toBe('hi there')
    // Incoming rows show the requester, outgoing rows the recipient.
    expect(store.incoming.value[0]!.person?.username).toBe('ada')
    expect(store.outgoing.value[0]!.person?.username).toBe('bob')
    expect(store.incomingCount.value).toBe(1)
  })

  it('sends the note and email normalised, and null when they are blank', async () => {
    const store = useConnectionRequests()

    await store.send('stranger-2', { note: '  lets build  ', email: '  Me@Example.COM ' })
    expect(state.rpcCalls[0]).toEqual({
      fn: 'send_connection_request',
      args: { p_recipient: 'stranger-2', p_note: 'lets build', p_email: 'me@example.com' }
    })

    // Both fields are optional: an empty ask shares nothing rather than ''.
    await store.send('stranger-3', { note: '   ', email: '' })
    expect(state.rpcCalls[1]!.args).toEqual({
      p_recipient: 'stranger-3',
      p_note: null,
      p_email: null
    })
  })

  it('maps a raised RPC message to a typed error and anything else to failed', async () => {
    const store = useConnectionRequests()

    state.rpcError = { message: 'alreadyConnected' }
    expect((await store.send('stranger-2')).error).toBe('alreadyConnected')

    state.rpcError = { message: 'incomingPending' }
    expect((await store.send('stranger-2')).error).toBe('incomingPending')

    // An unrecognised message is a transport/permission failure, not a rule.
    state.rpcError = { message: 'could not connect to server' }
    expect((await store.send('stranger-2')).error).toBe('failed')
  })

  it('refuses a note longer than the shared limit without calling the RPC', async () => {
    const store = useConnectionRequests()
    const { error } = await store.send('stranger-2', { note: 'x'.repeat(501) })
    expect(error).toBe('noteTooLong')
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('accepting answers the request and drops it from the incoming list', async () => {
    state.requests = [requestRow({ id: 'in-1' })]
    state.profiles = [{ id: 'stranger-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const store = useConnectionRequests()
    await store.loadAll()

    const { error } = await store.respond(store.incoming.value[0]!, true)

    expect(error).toBeUndefined()
    expect(state.rpcCalls[0]).toEqual({
      fn: 'respond_connection_request',
      args: { p_request: 'in-1', p_accept: true }
    })
    expect(store.incoming.value).toHaveLength(0)
  })

  it('declining uses the same RPC with accept=false', async () => {
    state.requests = [requestRow({ id: 'in-1' })]
    state.profiles = [{ id: 'stranger-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const store = useConnectionRequests()
    await store.loadAll()

    await store.respond(store.incoming.value[0]!, false)

    expect(state.rpcCalls[0]!.args).toEqual({ p_request: 'in-1', p_accept: false })
    expect(store.incoming.value).toHaveLength(0)
  })

  it('drops a card the server says is gone, so no dead button survives', async () => {
    state.requests = [requestRow({ id: 'in-1' })]
    state.profiles = [{ id: 'stranger-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const store = useConnectionRequests()
    await store.loadAll()

    state.rpcError = { message: 'alreadyAnswered' }
    const { error } = await store.respond(store.incoming.value[0]!, true)

    expect(error).toBe('alreadyAnswered')
    expect(store.incoming.value).toHaveLength(0)
  })

  it('withdrawing removes the outgoing ask', async () => {
    state.requests = [requestRow({ id: 'out-1', requester_id: 'viewer-1', recipient_id: 'stranger-2' })]
    state.profiles = [{ id: 'stranger-2', username: 'bob', display_name: 'Bob', avatar_url: null }]
    const store = useConnectionRequests()
    await store.loadAll()

    const { error } = await store.cancel(store.outgoing.value[0]!)

    expect(error).toBeUndefined()
    expect(state.rpcCalls[0]).toEqual({ fn: 'cancel_connection_request', args: { p_request: 'out-1' } })
    expect(store.outgoing.value).toHaveLength(0)
  })

  it('resolves the per-profile state the Connect button renders from', async () => {
    state.requests = [
      requestRow({ id: 'in-1', requester_id: 'stranger-1', recipient_id: 'viewer-1' }),
      requestRow({ id: 'out-1', requester_id: 'viewer-1', recipient_id: 'stranger-2' })
    ]
    state.profiles = [
      { id: 'stranger-1', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'stranger-2', username: 'bob', display_name: 'Bob', avatar_url: null }
    ]
    const store = useConnectionRequests()
    await store.loadAll()

    expect(store.outgoingTo('stranger-2')?.id).toBe('out-1')
    expect(store.incomingFrom('stranger-1')?.id).toBe('in-1')
    expect(store.outgoingTo('stranger-1')).toBeNull()
    expect(store.incomingFrom('stranger-2')).toBeNull()
    expect(store.outgoingTo(null)).toBeNull()
  })

  it('ensureLoaded fetches once, so several surfaces can ask for the same state', async () => {
    const store = useConnectionRequests()
    await store.ensureLoaded()
    const afterFirst = state.selectCalls
    expect(afterFirst).toBeGreaterThan(0)

    await store.ensureLoaded()
    expect(state.selectCalls).toBe(afterFirst)
  })
})
