// @vitest-environment node
//
// useChatRooms: Community Chat's "my rooms" list singleton behind the Chat
// tab and its header unread badge. Modeled on useDmGroups.test.ts, with the
// pieces that have no DM-group analog: the Main room (always present, pinned
// first, never unread — it has no membership row/read cursor at all), a
// directory-adjacent join/leave/delete surface dm_groups never needed since a
// DM group is closed at creation, and the batched online-count lookup
// (roomPresence.ts) that keeps a card list from opening one presence channel
// per card.
//
// Node environment: no DOM, no mount — mockNuxtImport still swaps the Nuxt
// auto-imports without paying for a Nuxt boot.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useChatRooms } from '~/composables/community/useChatRooms'

interface RoomRow {
  id: string
  kind: string
  title: string
  description: string | null
  creator_id: string | null
  member_count: number
  cover_url: string | null
  cover_kind: string | null
  message_count: number
  asset_count: number
  created_at: string
  last_message_at: string
  last_message_preview: string | null
  last_message_sender_id: string | null
}

interface MemberRow { room_id: string, last_read_at: string | null, role?: string }
interface PresenceRow { room_id: string, last_active_at: string }

type Handler = (payload: { new?: unknown, old?: unknown }) => void

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  roomRows: [] as RoomRow[],
  memberRows: [] as MemberRow[],
  presenceRows: [] as PresenceRow[],
  selects: [] as string[],
  orFilters: [] as string[],
  updates: [] as Array<{ table: string, values: Record<string, unknown>, filters: Record<string, unknown> }>,
  deletes: [] as Array<{ table: string, filters: Record<string, unknown> }>,
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  rpcData: 'room-new' as string | null,
  rpcError: null as { message: string } | null,
  topics: [] as string[],
  bindings: [] as Array<Record<string, unknown>>,
  handlers: [] as Handler[]
}

function roomOrMemberChain(table: string) {
  state.selects.push(table)
  const result = () => Promise.resolve({
    data: table === 'chat_room_members' ? state.memberRows : state.roomRows,
    error: null
  })
  const links: Record<string, unknown> = {
    eq: () => links,
    or: (expr: string) => { state.orFilters.push(expr); return links },
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function presenceChain() {
  const links: Record<string, unknown> = {
    in: () => links,
    gt: (_column: string, cutoff: string) => Promise.resolve({
      data: state.presenceRows.filter((r) => r.last_active_at > cutoff),
      error: null
    })
  }
  return links
}

function updateChain(table: string, values: Record<string, unknown>) {
  const filters: Record<string, unknown> = {}
  state.updates.push({ table, values, filters })
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({ error: null }).then(...args)
  }
  return links
}

function deleteChain(table: string) {
  const filters: Record<string, unknown> = {}
  state.deletes.push({ table, filters })
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({ error: null }).then(...args)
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
  from: vi.fn((table: string) => ({
    select: () => (table === 'chat_room_presence' ? presenceChain() : roomOrMemberChain(table)),
    update: (values: Record<string, unknown>) => updateChain(table, values),
    delete: () => deleteChain(table)
  })),
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: state.rpcError ? null : state.rpcData, error: state.rpcError })
  }),
  channel: vi.fn((topic: string) => {
    state.topics.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

function room(over: Partial<RoomRow> = {}): RoomRow {
  return {
    id: 'r1',
    kind: 'public',
    title: 'Desk',
    description: null,
    creator_id: 'peer-a',
    member_count: 2,
    cover_url: null,
    cover_kind: null,
    message_count: 0,
    asset_count: 0,
    created_at: '2026-07-01T00:00:00.000Z',
    last_message_at: '2026-07-30T12:00:00.000Z',
    last_message_preview: 'hello',
    last_message_sender_id: 'peer-a',
    ...over
  }
}

async function emitChange(): Promise<void> {
  for (const cb of state.handlers) cb({ new: {} })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useChatRooms', () => {
  beforeEach(async () => {
    state.roomRows = []
    state.memberRows = []
    state.presenceRows = []
    authMock.userId.value = 'viewer-1'
    const store = useChatRooms()
    store.stopRealtime()
    await store.load()
    state.selects = []
    state.orFilters = []
    state.updates = []
    state.deletes = []
    state.rpcCalls = []
    state.rpcData = 'room-new'
    state.rpcError = null
    state.topics = []
    state.bindings = []
    state.handlers = []
    vi.clearAllMocks()
  })

  it('clears the room list and issues no query while signed out', async () => {
    state.roomRows = [room()]
    authMock.userId.value = null

    const store = useChatRooms()
    await store.load()

    expect(store.rooms.value).toEqual([])
    expect(state.selects).toEqual([])
  })

  it('pins Main first regardless of activity recency, sorts the rest by last message', async () => {
    state.roomRows = [
      room({ id: 'r-old', title: 'Old', last_message_at: '2026-07-01T00:00:00.000Z' }),
      room({ id: 'r-new', title: 'New', last_message_at: '2026-07-30T00:00:00.000Z' }),
      room({ id: 'main-1', kind: 'main', title: 'Main', creator_id: null, last_message_at: '2026-01-01T00:00:00.000Z' })
    ]

    const store = useChatRooms()
    await store.load()

    expect(store.rooms.value.map((r) => r.id)).toEqual(['main-1', 'r-new', 'r-old'])
  })

  it('carries cover/stat columns through, and counts online members from recent presence rows only', async () => {
    state.roomRows = [room({ id: 'r1', cover_url: 'https://x.test/c.jpg', cover_kind: 'image', message_count: 12, asset_count: 3 })]
    state.presenceRows = [
      { room_id: 'r1', last_active_at: new Date().toISOString() }, // fresh
      { room_id: 'r1', last_active_at: '2020-01-01T00:00:00.000Z' } // long stale, filtered by the gt() cutoff
    ]

    const store = useChatRooms()
    await store.load()

    const r1 = store.rooms.value.find((r) => r.id === 'r1')!
    expect(r1.coverUrl).toBe('https://x.test/c.jpg')
    expect(r1.coverKind).toBe('image')
    expect(r1.messageCount).toBe(12)
    expect(r1.assetCount).toBe(3)
    expect(r1.onlineCount).toBe(1)
  })

  it('unread: never for Main or your own last message, only for a peer message past your cursor', async () => {
    state.roomRows = [
      room({ id: 'main-1', kind: 'main', title: 'Main', creator_id: null, last_message_sender_id: 'peer-a' }),
      room({ id: 'r-new', last_message_sender_id: 'peer-a' }),
      room({ id: 'r-mine', last_message_sender_id: 'viewer-1' }),
      room({ id: 'r-empty', last_message_preview: null, last_message_sender_id: null }),
      room({ id: 'r-read', last_message_at: '2026-07-30T12:00:00.000Z' }),
      room({ id: 'r-stale', last_message_at: '2026-07-30T12:00:00.000Z' })
    ]
    state.memberRows = [
      { room_id: 'r-mine', last_read_at: '2026-07-01T00:00:00.000Z' },
      { room_id: 'r-read', last_read_at: '2026-07-30T12:00:01.000Z' },
      { room_id: 'r-stale', last_read_at: '2026-07-30T11:59:59.000Z' }
    ]

    const store = useChatRooms()
    await store.load()

    const byId = new Map(store.rooms.value.map((r) => [r.id, r]))
    expect(byId.get('main-1')!.unread).toBe(false)
    expect(byId.get('r-new')!.unread).toBe(true)
    expect(byId.get('r-mine')!.unread).toBe(false)
    expect(byId.get('r-empty')!.unread).toBe(false)
    expect(byId.get('r-read')!.unread).toBe(false)
    expect(byId.get('r-stale')!.unread).toBe(true)
    expect(store.unreadRoomCount.value).toBe(2)
  })

  it('createRoom refuses while signed out and translates each raised rule', async () => {
    const store = useChatRooms()

    authMock.userId.value = null
    expect(await store.createRoom('public', 'Desk', '')).toEqual({ error: 'notSignedIn' })
    expect(state.rpcCalls).toEqual([])

    authMock.userId.value = 'viewer-1'
    const cases: Array<[string, string]> = [
      ['not_a_friend', 'notAFriend'],
      ['too_many_members', 'tooManyMembers'],
      ['invalid_cover', 'invalidCover'],
      ['invalid_kind', 'invalidKind'],
      ['rate_limited', 'rateLimited'],
      ['could not connect', 'failed']
    ]
    for (const [message, code] of cases) {
      state.rpcError = { message }
      expect(await store.createRoom('private', 'Desk', '', ['peer-a'])).toEqual({ error: code })
    }

    state.rpcError = null
    state.rpcData = null
    expect(await store.createRoom('public', 'Desk', '')).toEqual({ error: 'failed' })
  })

  it('createRoom sends kind/title/description/members/null-cover, then reloads so the new room shows', async () => {
    state.roomRows = [room({ id: 'room-new' })]
    const store = useChatRooms()

    const result = await store.createRoom('private', '  Desk  ', '  about  ', ['peer-a'])

    expect(result).toEqual({ roomId: 'room-new' })
    expect(state.rpcCalls).toEqual([{
      fn: 'create_chat_room',
      args: {
        p_kind: 'private',
        p_title: '  Desk  ',
        p_description: 'about',
        p_member_ids: ['peer-a'],
        p_cover_url: null,
        p_cover_kind: null
      }
    }])
    expect(store.rooms.value.map((r) => r.id)).toEqual(['room-new'])
  })

  it('createRoom forwards an already-uploaded cover to the RPC', async () => {
    state.roomRows = [room({ id: 'room-cover' })]
    const store = useChatRooms()

    await store.createRoom('public', 'Desk', '', [], { url: 'https://x.test/cover.jpg', kind: 'image' })

    expect(state.rpcCalls[0]!.args).toMatchObject({
      p_cover_url: 'https://x.test/cover.jpg',
      p_cover_kind: 'image'
    })
  })

  it('joinRoom translates each raised rule and reloads on success', async () => {
    const store = useChatRooms()

    authMock.userId.value = null
    expect(await store.joinRoom('r1')).toEqual({ error: 'notSignedIn' })

    authMock.userId.value = 'viewer-1'
    const cases: Array<[string, string]> = [
      ['not_a_public_room', 'notAPublicRoom'],
      ['room_not_found', 'roomNotFound'],
      ['rate_limited', 'rateLimited']
    ]
    for (const [message, code] of cases) {
      state.rpcError = { message }
      expect(await store.joinRoom('r1')).toEqual({ error: code })
    }

    state.rpcError = null
    state.roomRows = [room({ id: 'r1' })]
    expect(await store.joinRoom('r1')).toEqual({})
    expect(store.rooms.value.map((r) => r.id)).toEqual(['r1'])
  })

  it('leaveRoom deletes only the viewer own membership row and drops it from the list', async () => {
    state.roomRows = [room({ id: 'r1' })]
    const store = useChatRooms()
    await store.load()

    await store.leaveRoom('r1')

    expect(state.deletes).toHaveLength(1)
    expect(state.deletes[0]).toEqual({ table: 'chat_room_members', filters: { room_id: 'r1', profile_id: 'viewer-1' } })
    expect(store.rooms.value).toEqual([])
  })

  it('deleteRoom deletes the room row and drops it from the list', async () => {
    state.roomRows = [room({ id: 'r1' })]
    const store = useChatRooms()
    await store.load()

    await store.deleteRoom('r1')

    expect(state.deletes).toHaveLength(1)
    expect(state.deletes[0]).toEqual({ table: 'chat_rooms', filters: { id: 'r1' } })
    expect(store.rooms.value).toEqual([])
  })

  it('markRead drops the badge immediately, and is a no-op write for Main (no membership row)', async () => {
    state.roomRows = [
      room({ id: 'main-1', kind: 'main', title: 'Main', creator_id: null, last_message_sender_id: 'peer-a' }),
      room({ id: 'r1', last_message_sender_id: 'peer-a' })
    ]
    const store = useChatRooms()
    await store.load()
    expect(store.unreadRoomCount.value).toBe(1)

    await store.markRead('main-1')
    expect(state.updates).toEqual([])
    expect(store.rooms.value.find((r) => r.id === 'main-1')!.unread).toBe(false)

    const before = Date.now()
    await store.markRead('r1')
    expect(store.rooms.value.find((r) => r.id === 'r1')!.unread).toBe(false)
    expect(store.unreadRoomCount.value).toBe(0)
    expect(state.updates).toHaveLength(1)
    const write = state.updates[0]!
    expect(write.table).toBe('chat_room_members')
    expect(write.filters).toEqual({ room_id: 'r1', profile_id: 'viewer-1' })
    expect(Date.parse(write.values.last_read_at as string)).toBeGreaterThanOrEqual(before)
  })

  it('listens to the LISTED rooms and the viewer\'s own memberships, not every room in the app', async () => {
    state.memberRows = [{ room_id: 'r1', last_read_at: null, role: 'member' }]
    state.roomRows = [room({ id: 'r1' }), room({ id: 'main-1', kind: 'main', title: 'Main', creator_id: null })]
    const store = useChatRooms()
    await store.load()
    state.bindings = []
    store.startRealtime()

    expect(state.topics.at(-1)).toMatch(/^chat-rooms-\d+$/)
    const roomsUpdate = state.bindings.find((b) => b.table === 'chat_rooms' && b.event === 'UPDATE')
    expect(roomsUpdate?.filter).toBe('id=in.(main-1,r1)')
    for (const event of ['INSERT', 'UPDATE']) {
      expect(state.bindings.find((b) => b.table === 'chat_room_members' && b.event === event)?.filter).toBe('profile_id=eq.viewer-1')
    }
    // Nothing listens to every chat_rooms change any more.
    expect(state.bindings.some((b) => b.table === 'chat_rooms' && b.event === '*')).toBe(false)
  })

  it('patches a listed room from its update, without a query', async () => {
    state.memberRows = [{ room_id: 'r1', last_read_at: '2026-07-30T12:00:00.000Z', role: 'member' }]
    state.roomRows = [room({ id: 'r1', last_message_at: '2026-07-30T12:00:00.000Z' })]
    const store = useChatRooms()
    await store.load()
    state.bindings = []
    state.handlers = []
    store.startRealtime()
    state.selects = []

    const i = state.bindings.findIndex((b) => b.table === 'chat_rooms' && b.event === 'UPDATE')
    state.handlers[i]!({ new: room({ id: 'r1', last_message_at: '2026-07-30T13:00:00.000Z', last_message_preview: 'new one', live_started_at: '2026-07-30T13:00:00.000Z' } as Partial<RoomRow>) })

    const r1 = store.rooms.value[0]!
    expect(r1.lastMessagePreview).toBe('new one')
    expect(r1.unread).toBe(true)
    expect(r1.liveStartedAt).toBe('2026-07-30T13:00:00.000Z')
    expect(state.selects).toEqual([])
  })

  it('clears unread when the viewer\'s own read cursor moves, without a query', async () => {
    state.memberRows = [{ room_id: 'r1', last_read_at: null, role: 'member' }]
    state.roomRows = [room({ id: 'r1' })]
    const store = useChatRooms()
    await store.load()
    expect(store.rooms.value[0]!.unread).toBe(true)
    state.bindings = []
    state.handlers = []
    store.startRealtime()
    state.selects = []

    const i = state.bindings.findIndex((b) => b.table === 'chat_room_members' && b.event === 'UPDATE')
    state.handlers[i]!({ new: { room_id: 'r1', profile_id: 'viewer-1', last_read_at: '2026-07-30T12:00:01.000Z', role: 'member' } })
    expect(store.rooms.value[0]!.unread).toBe(false)
    expect(state.selects).toEqual([])
  })

  it('reloads when the viewer joins or leaves a room', async () => {
    const store = useChatRooms()
    store.startRealtime()
    state.roomRows = [room({ id: 'r-new' })]
    const join = state.bindings.findIndex((b) => b.table === 'chat_room_members' && b.event === 'INSERT')
    state.handlers[join]!({ new: { room_id: 'r-new', profile_id: 'viewer-1' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.rooms.value.map((r) => r.id)).toEqual(['r-new'])

    // Someone else leaving one of the viewer's rooms doesn't reload the list.
    const leave = state.bindings.findIndex((b) => b.table === 'chat_room_members' && b.event === 'DELETE')
    state.selects = []
    state.handlers[leave]!({ old: { room_id: 'r-new', profile_id: 'someone-else' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(state.selects).toEqual([])
  })

  it('reads the viewer\'s role with the list: owner by role, not by who created the room', async () => {
    state.memberRows = [
      { room_id: 'r-inherited', last_read_at: null, role: 'owner' },
      { room_id: 'r-created', last_read_at: null, role: 'member' }
    ]
    state.roomRows = [
      room({ id: 'r-inherited', creator_id: 'someone-who-left' }),
      room({ id: 'r-created', creator_id: 'viewer-1' }),
      room({ id: 'main-1', kind: 'main', title: 'Main', creator_id: null })
    ]
    const store = useChatRooms()
    await store.load()
    const role = Object.fromEntries(store.rooms.value.map((r) => [r.id, r.viewerRole]))
    expect(role).toEqual({ 'main-1': null, 'r-inherited': 'owner', 'r-created': 'member' })
  })

  it('re-subscribing drops the old channel and takes a fresh topic', () => {
    const store = useChatRooms()
    store.startRealtime()
    store.startRealtime()

    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(state.topics).toHaveLength(2)
    expect(state.topics[0]).not.toBe(state.topics[1])
  })

  it('opens no channel while signed out', () => {
    authMock.userId.value = null
    useChatRooms().startRealtime()
    expect(client.channel).not.toHaveBeenCalled()
  })
})
