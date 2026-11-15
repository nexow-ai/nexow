// @vitest-environment happy-dom
//
// useChatRoomChat: one chat-room thread. Modeled directly on
// useDmGroupChat.test.ts — same paging contract (newest page first via
// order(created_at, desc).limit(PAGE_SIZE + 1), flipped for display) — plus
// the genuinely new surface this composable adds over the DM-group thread:
// multi-kind send() (text/sticker need a body, image/video/gif need media),
// sender-only soft delete, a live-buffer cap for a high-traffic room, and a
// second realtime event (UPDATE, for soft-delete) alongside INSERT.
//
// happy-dom (not the full Nuxt environment): the composable registers an
// onBeforeUnmount teardown, so it needs a real component instance to prove
// the channel is released — but nothing here needs a Nuxt app.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useChatRoomChat } from '~/composables/community/useChatRoomChat'

interface MessageRow {
  id: string
  room_id: string
  sender_id: string
  kind: string
  body: string | null
  media_url: string | null
  media_meta: unknown
  created_at: string
  deleted_at: string | null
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
  rows: [] as MessageRow[],
  profiles: [] as ProfileRow[],
  messageError: null as { message: string } | null,
  queries: [] as Array<{ room: string | null, lt: string | null, desc: boolean, limit: number }>,
  profileQueries: [] as string[][],
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  rpcData: null as MessageRow | null,
  rpcError: null as { message: string } | null,
  topics: [] as string[],
  bindings: [] as Array<Record<string, unknown>>,
  handlers: [] as Handler[],
  insertHandlers: [] as Handler[],
  updateHandlers: [] as Handler[]
}

/** A miniature PostgREST: honours eq/lt/order/limit so paging is really tested. */
function messageChain() {
  const q = { room: null as string | null, lt: null as string | null, desc: false, limit: Number.POSITIVE_INFINITY }
  const result = () => {
    if (state.messageError) return Promise.resolve({ data: null, error: state.messageError })
    state.queries.push({ ...q })
    let rows = state.rows.filter((r) => r.room_id === q.room)
    if (q.lt) rows = rows.filter((r) => r.created_at < q.lt!)
    rows = [...rows].sort((a, b) => (q.desc
      ? b.created_at.localeCompare(a.created_at)
      : a.created_at.localeCompare(b.created_at)))
    return Promise.resolve({ data: rows.slice(0, q.limit), error: null })
  }
  const links: Record<string, unknown> = {
    eq: (column: string, value: string) => { if (column === 'room_id') q.room = value; return links },
    lt: (_column: string, value: string) => { q.lt = value; return links },
    order: (_column: string, opts?: { ascending?: boolean }) => { q.desc = opts?.ascending === false; return links },
    limit: (n: number) => { q.limit = n; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function profileChain() {
  const links: Record<string, unknown> = {
    in: (_column: string, values: string[]) => {
      state.profileQueries.push(values)
      const data = state.profiles.filter((p) => values.includes(p.id))
      return Promise.resolve({ data, error: null })
    }
  }
  return links
}

const channelMock = {
  on: vi.fn((type: string, opts: Record<string, unknown>, cb: Handler) => {
    state.bindings.push(opts)
    state.handlers.push(cb)
    if (opts.event === 'INSERT') state.insertHandlers.push(cb)
    if (opts.event === 'UPDATE') state.updateHandlers.push(cb)
    return channelMock
  }),
  subscribe: vi.fn(() => channelMock)
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => (table === 'profiles' ? profileChain() : messageChain())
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

const BASE = Date.UTC(2026, 6, 30, 0, 0, 0)

/** `count` text messages in `room`, oldest first, one minute apart. */
function history(count: number, room = 'r1', sender = 'peer-a'): MessageRow[] {
  return Array.from({ length: count }, (_unused, i) => ({
    id: `m${i + 1}`,
    room_id: room,
    sender_id: sender,
    kind: 'text',
    body: `line ${i + 1}`,
    media_url: null,
    media_meta: null,
    created_at: new Date(BASE + i * 60_000).toISOString(),
    deleted_at: null
  }))
}

let api: ReturnType<typeof useChatRoomChat>

function mountChat(roomId = 'r1'): VueWrapper {
  const Harness = defineComponent({
    setup() {
      api = useChatRoomChat(roomId)
      return () => null
    }
  })
  return mount(Harness)
}

async function emitInsert(row: MessageRow): Promise<void> {
  for (const cb of state.insertHandlers) cb({ new: row })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function emitUpdate(row: MessageRow): void {
  for (const cb of state.updateHandlers) cb({ new: row })
}

describe('useChatRoomChat', () => {
  beforeEach(() => {
    state.rows = []
    state.profiles = [
      { id: 'peer-a', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'viewer-1', username: 'me', display_name: 'Me', avatar_url: null }
    ]
    state.messageError = null
    state.queries = []
    state.profileQueries = []
    state.rpcCalls = []
    state.rpcData = null
    state.rpcError = null
    state.topics = []
    state.bindings = []
    state.handlers = []
    state.insertHandlers = []
    state.updateHandlers = []
    authMock.userId.value = 'viewer-1'
    vi.clearAllMocks()
  })

  it('opens on the NEWEST page of history, handed back oldest-first', async () => {
    state.rows = history(60)
    mountChat()
    await api.load()

    expect(state.queries).toEqual([{ room: 'r1', lt: null, desc: true, limit: 51 }])
    expect(api.messages.value).toHaveLength(50)
    expect(api.messages.value[0]!.id).toBe('m11')
    expect(api.messages.value.at(-1)!.id).toBe('m60')
    expect(api.hasMore.value).toBe(true)
    expect(api.error.value).toBeNull()
  })

  it('a failed read becomes an error, never a thread that looks empty', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()

    state.messageError = { message: 'permission denied' }
    await api.load()

    expect(api.error.value).toBe('permission denied')
    expect(api.messages.value).toHaveLength(2)
  })

  it('resolves each sender once, caching the misses', async () => {
    state.rows = history(1, 'r1', 'peer-a')
    mountChat()
    await api.load()

    expect(state.profileQueries).toEqual([['peer-a']])
    expect(api.messages.value[0]!.sender).toEqual({ username: 'ada', display_name: 'Ada', avatar_url: null })

    await api.load()
    expect(state.profileQueries).toHaveLength(1)
  })

  it('loadOlder walks back a page at a time and stops when history runs out', async () => {
    state.rows = history(120)
    mountChat()
    await api.load()
    expect(api.messages.value[0]!.id).toBe('m71')

    await api.loadOlder()
    expect(api.messages.value).toHaveLength(100)
    expect(api.messages.value[0]!.id).toBe('m21')
    expect(api.hasMore.value).toBe(true)

    await api.loadOlder()
    expect(api.messages.value).toHaveLength(120)
    expect(api.hasMore.value).toBe(false)

    await api.loadOlder()
    expect(state.queries).toHaveLength(3)
  })

  it('send refuses a signed-out viewer without calling the RPC', async () => {
    mountChat()
    authMock.userId.value = null
    expect(await api.send('text', { body: 'hi' })).toEqual({ error: 'notSignedIn' })
    expect(state.rpcCalls).toEqual([])
  })

  it('send posts a text message through the RPC with the right args and shows it immediately', async () => {
    state.rows = history(2)
    state.rpcData = {
      id: 'm-sent',
      room_id: 'r1',
      sender_id: 'viewer-1',
      kind: 'text',
      body: 'hey team',
      media_url: null,
      media_meta: null,
      created_at: new Date(BASE + 999_000).toISOString(),
      deleted_at: null
    }
    mountChat()
    await api.load()

    const result = await api.send('text', { body: 'hey team' })

    expect(result).toEqual({})
    expect(state.rpcCalls).toEqual([{
      fn: 'send_chat_message',
      args: { p_room: 'r1', p_kind: 'text', p_body: 'hey team', p_media_url: null, p_media_meta: null }
    }])
    const sent = api.messages.value.at(-1)!
    expect(sent.id).toBe('m-sent')
    expect(sent.kind).toBe('text')
    expect(sent.sender?.username).toBe('me')
  })

  it('send posts an image message with mediaUrl/mediaMeta and no body', async () => {
    state.rpcData = {
      id: 'm-img',
      room_id: 'r1',
      sender_id: 'viewer-1',
      kind: 'image',
      body: null,
      media_url: 'https://example.test/pic.jpg',
      media_meta: { width: 100, height: 80 },
      created_at: new Date(BASE + 999_000).toISOString(),
      deleted_at: null
    }
    mountChat()

    const result = await api.send('image', { mediaUrl: 'https://example.test/pic.jpg', mediaMeta: { width: 100, height: 80 } })

    expect(result).toEqual({})
    expect(state.rpcCalls[0]!.args).toEqual({
      p_room: 'r1',
      p_kind: 'image',
      p_body: null,
      p_media_url: 'https://example.test/pic.jpg',
      p_media_meta: { width: 100, height: 80 }
    })
    expect(api.messages.value.at(-1)!.mediaUrl).toBe('https://example.test/pic.jpg')
  })

  it('send maps each raised RPC rule to an i18n code, and a silent RPC is a failure too', async () => {
    mountChat()
    const cases: Array<[string, string]> = [
      ['not_a_member', 'notAMember'],
      ['empty_body', 'emptyBody'],
      ['missing_media', 'missingMedia'],
      ['invalid_kind', 'invalidKind'],
      ['rate_limited', 'rateLimited'],
      ['could not connect', 'failed']
    ]
    for (const [message, code] of cases) {
      state.rpcError = { message }
      expect(await api.send('text', { body: 'hi' })).toEqual({ error: code })
    }

    state.rpcError = null
    state.rpcData = null
    expect(await api.send('text', { body: 'hi' })).toEqual({ error: 'failed' })
  })

  it('deleteMessage soft-deletes locally after the RPC succeeds', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()

    const result = await api.deleteMessage('m1')

    expect(result).toEqual({})
    expect(state.rpcCalls).toEqual([{ fn: 'delete_chat_message', args: { p_message: 'm1' } }])
    const deleted = api.messages.value.find((m) => m.id === 'm1')!
    expect(deleted.deletedAt).not.toBeNull()
    expect(deleted.body).toBeNull()
  })

  it('a realtime echo of the message send() already appended does not duplicate it', async () => {
    state.rows = history(2)
    state.rpcData = {
      id: 'm-sent',
      room_id: 'r1',
      sender_id: 'viewer-1',
      kind: 'text',
      body: 'hey',
      media_url: null,
      media_meta: null,
      created_at: new Date(BASE + 999_000).toISOString(),
      deleted_at: null
    }
    mountChat()
    await api.load()
    api.startRealtime()
    await api.send('text', { body: 'hey' })
    expect(api.messages.value).toHaveLength(3)

    await emitInsert(state.rpcData)
    expect(api.messages.value).toHaveLength(3)

    await emitInsert({ ...state.rpcData, id: 'm-peer', sender_id: 'peer-a', body: 'hi' })
    expect(api.messages.value).toHaveLength(4)
  })

  it('a realtime UPDATE applies a soft-delete made from another device', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()
    api.startRealtime()

    emitUpdate({ ...state.rows[0]!, body: null, media_url: null, media_meta: null, deleted_at: new Date().toISOString() })

    expect(api.messages.value[0]!.deletedAt).not.toBeNull()
    expect(api.messages.value[0]!.body).toBeNull()
  })

  it('trims the live buffer once it grows past the cap, without discarding queryable history', async () => {
    state.rows = history(310)
    mountChat()
    await api.load()
    api.startRealtime()

    for (let i = 0; i < 20; i++) {
      await emitInsert({
        id: `live-${i}`,
        room_id: 'r1',
        sender_id: 'peer-a',
        kind: 'text',
        body: `live ${i}`,
        media_url: null,
        media_meta: null,
        created_at: new Date(BASE + (400 + i) * 60_000).toISOString(),
        deleted_at: null
      })
    }

    expect(api.messages.value.length).toBeLessThanOrEqual(300)
    expect(api.hasMore.value).toBe(true)
    expect(api.messages.value.at(-1)!.id).toBe('live-19')
  })

  it('subscribes to both INSERT and UPDATE filtered to this room, and releases on unmount', () => {
    const wrapper = mountChat('r-42')
    api.startRealtime()

    expect(state.topics[0]).toMatch(/^chat-room-r-42-\d+$/)
    expect(state.bindings).toEqual([
      { event: 'INSERT', schema: 'public', table: 'chat_room_messages', filter: 'room_id=eq.r-42' },
      { event: 'UPDATE', schema: 'public', table: 'chat_room_messages', filter: 'room_id=eq.r-42' }
    ])

    wrapper.unmount()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
  })

  it('startHeartbeat pings touch_room_presence immediately, then every interval, until stopped', () => {
    vi.useFakeTimers()
    try {
      mountChat('r-42')
      api.startHeartbeat()
      expect(state.rpcCalls).toEqual([{ fn: 'touch_room_presence', args: { p_room: 'r-42' } }])

      vi.advanceTimersByTime(30_000)
      expect(state.rpcCalls).toHaveLength(2)
      vi.advanceTimersByTime(30_000)
      expect(state.rpcCalls).toHaveLength(3)

      api.stopHeartbeat()
      vi.advanceTimersByTime(60_000)
      expect(state.rpcCalls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('startHeartbeat is idempotent — calling it twice does not double the interval', () => {
    vi.useFakeTimers()
    try {
      mountChat('r-42')
      api.startHeartbeat()
      api.startHeartbeat()
      expect(state.rpcCalls).toHaveLength(1)

      vi.advanceTimersByTime(30_000)
      expect(state.rpcCalls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('unmounting stops the heartbeat alongside realtime', () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountChat('r-42')
      api.startHeartbeat()
      wrapper.unmount()

      vi.advanceTimersByTime(60_000)
      expect(state.rpcCalls).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

// 0208: moderation in the thread — mutes and slow mode refuse a send (slow mode says when
// sending opens again), pins track the room's pinned bar, a moderator's delete unpins.
describe('useChatRoomChat — moderation', () => {
  beforeEach(() => {
    state.rows = []
    state.rpcCalls = []
    state.rpcError = null
    state.handlers = []
  })

  it('tells a muted sender, and a slowed one when they can send again', async () => {
    mountChat()
    state.rpcError = { message: 'muted' }
    expect(await api.send('text', { body: 'hi' })).toEqual({ error: 'muted' })
    state.rpcError = { message: 'slow_mode', details: '2026-11-14T10:00:30Z' } as typeof state.rpcError
    expect(await api.send('text', { body: 'hi' })).toEqual({ error: 'slowMode', retryAt: Date.parse('2026-11-14T10:00:30Z') })
    state.rpcError = { message: 'slow_mode' }
    expect(await api.send('text', { body: 'hi' })).toEqual({ error: 'slowMode' })
  })

  it('follows pins from realtime: a loaded message pinned and unpinned', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()
    api.startRealtime()

    const pinnedAt = new Date().toISOString()
    emitUpdate({ ...state.rows[1]!, pinned_at: pinnedAt } as MessageRow)
    expect(api.messages.value.find((m) => m.id === state.rows[1]!.id)!.pinnedAt).toBe(pinnedAt)
    expect(api.pinned.value.map((m) => m.id)).toEqual([state.rows[1]!.id])

    emitUpdate({ ...state.rows[1]!, pinned_at: null } as MessageRow)
    expect(api.pinned.value).toEqual([])
  })

  it('a moderator\'s delete (seen through realtime) unpins and says who deleted it', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()
    api.startRealtime()
    emitUpdate({ ...state.rows[0]!, pinned_at: new Date().toISOString() } as MessageRow)
    expect(api.pinned.value).toHaveLength(1)

    emitUpdate({ ...state.rows[0]!, body: null, deleted_at: new Date().toISOString(), deleted_by: 'mod-1', pinned_at: null } as MessageRow)
    const gone = api.messages.value[0]!
    expect(gone.deletedBy).toBe('mod-1')
    expect(api.pinned.value).toEqual([])
  })

  it('refuses to delete a live session\'s card while it is on air', async () => {
    mountChat()
    state.rpcError = { message: 'live_open' }
    expect(await api.deleteMessage('m-live')).toEqual({ error: 'liveOpen' })
  })
})
