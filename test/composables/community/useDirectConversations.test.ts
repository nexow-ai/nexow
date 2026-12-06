// @vitest-environment node
//
// useDirectConversations: the 1:1 DM inbox singleton.
//
// A conversation row is symmetric (profile_a / profile_b) and the viewer can be
// on either side, so every field the inbox renders is derived: which id is "the
// peer", whether the last message is the viewer's own ("You: " prefix), and
// whether the thread has started at all. Getting the sides mixed up shows the
// viewer their own avatar in their own inbox, which is exactly the kind of bug
// that looks plausible on screen.
//
// The other thing pinned here is the query seam: the `.or()` must name the
// viewer on BOTH columns (RLS scopes the rows, the filter narrows them), the
// realtime binding must stay unfiltered (a filter would miss the other side's
// last-message bump), and each subscription must take a fresh topic.
//
// Node environment: no DOM, no mount — mockNuxtImport still swaps the Nuxt
// auto-imports without paying for a Nuxt boot.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useDirectConversations } from '~/composables/community/useDirectConversations'

interface ConversationRow {
  id: string
  profile_a: string
  profile_b: string
  last_message_at: string | null
  last_message_body: string | null
  last_message_sender_id: string | null
}

interface ProfileRow {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

type Handler = (payload: { new?: unknown }) => void

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  conversationRows: [] as ConversationRow[],
  profileRows: [] as ProfileRow[],
  selects: [] as string[],
  orFilters: [] as string[],
  inFilters: [] as string[][],
  topics: [] as string[],
  bindings: [] as Array<Record<string, unknown>>,
  handlers: [] as Handler[]
}

function selectChain(table: string) {
  state.selects.push(table)
  const result = () => Promise.resolve({
    data: table === 'dm_conversations' ? state.conversationRows : state.profileRows,
    error: null
  })
  const links: Record<string, unknown> = {
    or: (filter: string) => { state.orFilters.push(filter); return links },
    in: (_column: string, values: string[]) => { state.inFilters.push(values); return links },
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const channelMock = {
  on: vi.fn((_type: string, opts: Record<string, unknown>, cb: Handler) => {
    state.bindings.push(opts)
    state.handlers.push(cb)
    return channelMock
  }),
  subscribe: vi.fn(() => channelMock)
}

const client = {
  from: vi.fn((table: string) => ({ select: () => selectChain(table) })),
  channel: vi.fn((topic: string) => {
    state.topics.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

function conversation(over: Partial<ConversationRow> = {}): ConversationRow {
  return {
    id: 'c1',
    profile_a: 'viewer-1',
    profile_b: 'peer-a',
    last_message_at: '2026-07-30T12:00:00.000Z',
    last_message_body: 'hello',
    last_message_sender_id: 'peer-a',
    ...over
  }
}

async function emitChange(): Promise<void> {
  for (const cb of state.handlers) cb({ new: {} })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useDirectConversations', () => {
  beforeEach(async () => {
    state.conversationRows = []
    state.profileRows = []
    authMock.userId.value = 'viewer-1'
    // Module singleton: drop the previous case's list and channel…
    const store = useDirectConversations()
    store.stopRealtime()
    await store.load()
    // …then start recording, so the reset above is invisible to the assertions.
    state.selects = []
    state.orFilters = []
    state.inFilters = []
    state.topics = []
    state.bindings = []
    state.handlers = []
    vi.clearAllMocks()
  })

  it('clears the inbox and issues no query while signed out', async () => {
    state.conversationRows = [conversation()]
    authMock.userId.value = null

    const store = useDirectConversations()
    await store.load()

    expect(store.conversations.value).toEqual([])
    expect(state.selects).toEqual([])
  })

  it('resolves the peer from whichever side the viewer is on, and flags their own last message', async () => {
    state.conversationRows = [
      conversation({ id: 'c-a', profile_a: 'viewer-1', profile_b: 'peer-a', last_message_sender_id: 'peer-a' }),
      conversation({ id: 'c-b', profile_a: 'peer-b', profile_b: 'viewer-1', last_message_sender_id: 'viewer-1' })
    ]
    state.profileRows = [
      { id: 'peer-a', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'peer-b', username: 'bob', display_name: 'Bob', avatar_url: 'https://cdn.test/b.png' }
    ]

    const store = useDirectConversations()
    await store.load()

    expect(store.conversations.value.map((c) => c.peer.username)).toEqual(['ada', 'bob'])
    expect(store.conversations.value[0]!.lastMessageMine).toBe(false)
    expect(store.conversations.value[1]!.lastMessageMine).toBe(true)
    expect(store.conversations.value[1]!.peer.avatar_url).toBe('https://cdn.test/b.png')
    expect(store.conversations.value[0]!.lastMessageBody).toBe('hello')
    expect(store.loading.value).toBe(false)

    // Both columns are named, or the query drops half the viewer's threads.
    expect(state.orFilters).toEqual(['profile_a.eq.viewer-1,profile_b.eq.viewer-1'])
  })

  it('hides conversations that were created but never written to', async () => {
    state.conversationRows = [
      conversation({ id: 'c-started' }),
      conversation({ id: 'c-empty', profile_b: 'peer-z', last_message_at: null, last_message_body: null })
    ]
    state.profileRows = [{ id: 'peer-a', username: 'ada', display_name: 'Ada', avatar_url: null }]

    const store = useDirectConversations()
    await store.load()

    expect(store.conversations.value.map((c) => c.id)).toEqual(['c-started'])
    // …and the empty thread's peer is never even looked up.
    expect(state.inFilters).toEqual([['peer-a']])
  })

  it('fetches each peer once and still renders a row whose profile could not be read', async () => {
    state.conversationRows = [
      conversation({ id: 'c-1', profile_b: 'peer-a' }),
      conversation({ id: 'c-2', profile_b: 'peer-a' }),
      conversation({ id: 'c-3', profile_b: 'peer-missing' })
    ]
    state.profileRows = [{ id: 'peer-a', username: 'ada', display_name: 'Ada', avatar_url: null }]

    const store = useDirectConversations()
    await store.load()

    expect(state.inFilters).toEqual([['peer-a', 'peer-missing']])
    // A blocked/deleted profile falls back to a bare row rather than crashing the inbox.
    expect(store.conversations.value[2]!.peer).toEqual({
      id: 'peer-missing',
      username: null,
      display_name: null,
      avatar_url: null
    })
  })

  it('skips the profile lookup entirely when there are no started threads', async () => {
    const store = useDirectConversations()
    await store.load()

    expect(store.conversations.value).toEqual([])
    expect(state.selects).toEqual(['dm_conversations'])
  })

  it('subscribes RLS-wide (no column filter) and re-pulls the ordered list on any change', async () => {
    const store = useDirectConversations()
    store.startRealtime()

    expect(state.topics[0]).toMatch(/^dm-conversations-\d+$/)
    expect(state.bindings[0]).toEqual({ event: '*', schema: 'public', table: 'dm_conversations' })

    state.conversationRows = [conversation({ id: 'c-live' })]
    state.profileRows = [{ id: 'peer-a', username: 'ada', display_name: 'Ada', avatar_url: null }]
    await emitChange()

    expect(store.conversations.value.map((c) => c.id)).toEqual(['c-live'])
  })

  // The dock popup and two Inbox hubs (Community + Account) can hold it at once:
  // one closing must not tear the channel down under the others.
  it('is refcounted: one channel for all holders, dropped by the last stop', () => {
    const store = useDirectConversations()
    store.startRealtime()
    store.startRealtime()
    expect(client.channel).toHaveBeenCalledTimes(1)

    store.stopRealtime()
    expect(client.removeChannel).not.toHaveBeenCalled()
    store.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    store.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)

    // A fresh hold after the last release takes a fresh topic.
    store.startRealtime()
    expect(state.topics[0]).not.toBe(state.topics[1])
    store.stopRealtime()
  })

  it('opens no channel while signed out', () => {
    authMock.userId.value = null
    useDirectConversations().startRealtime()
    expect(client.channel).not.toHaveBeenCalled()
  })
})
