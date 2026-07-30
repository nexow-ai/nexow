// CommunityConnectionRequests: the You tab's Requests surface — the asks
// waiting on the viewer (note, shared email, Accept/Decline) and the asks the
// viewer sent (withdrawable).
//
// The behaviour worth pinning: an incoming card shows the whole ask, because
// that IS the decision; accepting replaces it with the "now a contact" row that
// carries the Message button, because the conversation is the point of
// accepting; and declining is silent.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ConnectionRequests from '~/components/community/ConnectionRequests.vue'
import { useConnectionRequests } from '~/composables/community/useConnectionRequests'

enableAutoUnmount(afterEach)

const { authMock, state, openMessagesWith } = vi.hoisted(() => ({
  authMock: {
    isAuthenticated: { value: true },
    userId: { value: 'viewer-1' as string | null },
    email: { value: 'viewer@example.com' },
    profile: { value: { id: 'viewer-1', username: 'viewer' } as Record<string, unknown> | null }
  },
  state: {
    requests: [] as Array<Record<string, unknown>>,
    profiles: [] as Array<Record<string, unknown>>,
    rpcCalls: [] as Array<{ fn: string, args: unknown }>
  },
  openMessagesWith: vi.fn()
}))

function chain(table: string) {
  const filters: Record<string, unknown> = {}
  const resolve = () => {
    if (table === 'profiles') {
      const ids = (filters.id ?? []) as string[]
      return { data: state.profiles.filter((p) => ids.includes(p.id as string)), error: null }
    }
    if (table !== 'profile_connection_requests') return { data: [], error: null }
    return {
      data: state.requests.filter((row) =>
        Object.entries(filters).every(([column, value]) => row[column] === value)
      ),
      error: null
    }
  }
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    in: (column: string, values: unknown) => { filters[column] = values; return links },
    order: () => links,
    limit: () => links,
    is: () => links,
    or: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve(resolve()).then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) })),
  rpc: vi.fn((fn: string, args: unknown) => {
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: fn === 'respond_connection_request' ? 'accepted' : null, error: null })
  }),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useMessagesPopup', () => () => ({
  messagesOpen: { value: false },
  chatRequest: { value: null },
  toggleMessages: vi.fn(),
  openMessages: vi.fn(),
  openMessagesWith
}))

function pendingIn(over: Record<string, unknown> = {}) {
  return {
    id: 'in-1',
    requester_id: 'ada-1',
    recipient_id: 'viewer-1',
    note: null,
    contact_email: null,
    status: 'pending',
    created_at: new Date().toISOString(),
    responded_at: null,
    ...over
  }
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

describe('CommunityConnectionRequests', () => {
  beforeEach(async () => {
    state.requests = []
    state.profiles = [
      { id: 'ada-1', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'bob-1', username: 'bob', display_name: 'Bob', avatar_url: null }
    ]
    state.rpcCalls = []
    vi.clearAllMocks()
    // Module singleton: reset the lists between cases.
    await useConnectionRequests().loadAll()
  })

  it('renders the whole ask — note and shared email — on an incoming request', async () => {
    state.requests = [pendingIn({ note: 'saw your dashboard, lets talk', contact_email: 'ada@example.com' })]
    await useConnectionRequests().loadAll()

    const wrapper = await mountSuspended(ConnectionRequests)
    await settle()

    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.text()).toContain('wants to connect')
    expect(wrapper.text()).toContain('saw your dashboard, lets talk')
    expect(wrapper.text()).toContain('ada@example.com')
    expect(wrapper.find('a[href="mailto:ada@example.com"]').exists()).toBe(true)
  })

  it('accepting calls the RPC and swaps the card for a Message affordance', async () => {
    state.requests = [pendingIn({ note: 'hello' })]
    await useConnectionRequests().loadAll()

    const wrapper = await mountSuspended(ConnectionRequests)
    await settle()

    const accept = wrapper.findAll('button').find((button) => button.text().includes('Accept'))
    expect(accept).toBeTruthy()
    await accept!.trigger('click')
    await settle()

    expect(state.rpcCalls).toContainEqual({
      fn: 'respond_connection_request',
      args: { p_request: 'in-1', p_accept: true }
    })
    // The ask is gone; the payoff row is what's left.
    expect(wrapper.text()).not.toContain('wants to connect')
    expect(wrapper.text()).toContain('is now a contact')

    const message = wrapper.findAll('button').find((button) => button.text().includes('Message'))
    expect(message).toBeTruthy()
    await message!.trigger('click')
    expect(openMessagesWith).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ada-1', username: 'ada' })
    )
  })

  it('declining answers with accept=false and leaves nothing behind', async () => {
    state.requests = [pendingIn()]
    await useConnectionRequests().loadAll()

    const wrapper = await mountSuspended(ConnectionRequests)
    await settle()

    const decline = wrapper.findAll('button').find((button) => button.text().includes('Decline'))
    await decline!.trigger('click')
    await settle()

    expect(state.rpcCalls).toContainEqual({
      fn: 'respond_connection_request',
      args: { p_request: 'in-1', p_accept: false }
    })
    // Declining is quiet: no "now a contact" row, no leftover card.
    expect(wrapper.text()).not.toContain('wants to connect')
    expect(wrapper.text()).not.toContain('is now a contact')
  })

  it('lists sent asks separately and withdraws them', async () => {
    state.requests = [
      { ...pendingIn(), id: 'out-1', requester_id: 'viewer-1', recipient_id: 'bob-1' }
    ]
    await useConnectionRequests().loadAll()

    const wrapper = await mountSuspended(ConnectionRequests)
    await settle()

    expect(wrapper.text()).toContain('Bob')
    expect(wrapper.text()).toContain("hasn't answered yet")

    const withdraw = wrapper.findAll('button').find((button) => button.text().includes('Withdraw'))
    await withdraw!.trigger('click')
    await settle()

    expect(state.rpcCalls).toContainEqual({ fn: 'cancel_connection_request', args: { p_request: 'out-1' } })
    expect(wrapper.text()).not.toContain("hasn't answered yet")
  })

  it('says what the surface is for when there is nothing waiting', async () => {
    const wrapper = await mountSuspended(ConnectionRequests)
    await settle()

    expect(wrapper.text()).toContain('No connection requests.')
  })
})
