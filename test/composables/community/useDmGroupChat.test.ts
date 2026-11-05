// @vitest-environment happy-dom
//
// useDmGroupChat: one group-DM thread.
//
// The paging contract is the load-bearing part. History is read NEWEST page
// first (`order(created_at, desc).limit(PAGE_SIZE + 1)`) and flipped for
// display; asking for it ascending with a LIMIT hands back the OLDEST N, which
// opens every long thread on ancient history. The extra +1 row is the only
// signal for "there is more", so it must not leak into the rendered list. The
// mocked query here honours the recorded order/limit/lt for real, so flipping
// the direction or dropping the slice fails these tests instead of quietly
// changing what the reader sees.
//
// The rest is what the source's comments flag: a failed read must NOT render as
// "no messages yet" (error is a distinct state), sender profiles are resolved
// once and cached (including the miss, so a deleted account isn't re-queried per
// message), and the same message arriving twice — once from send()'s optimistic
// append and once over Realtime — must land once.
//
// happy-dom (not the full Nuxt environment): the composable registers an
// onBeforeUnmount teardown, so it needs a real component instance to prove the
// channel is released — but nothing here needs a Nuxt app.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useDmGroupChat } from '~/composables/community/useDmGroupChat'

interface MessageRow {
  id: string
  group_id: string
  sender_id: string
  body: string
  created_at: string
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
  /** Every message query the composable issued, as the mock understood it. */
  queries: [] as Array<{ group: string | null, lt: string | null, desc: boolean, limit: number }>,
  profileQueries: [] as string[][],
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  rpcData: 'm-sent' as unknown,
  removedFiles: [] as string[][],
  rpcError: null as { message: string } | null,
  reactions: [] as Array<{ message_id: string, group_id: string, user_id: string, emoji: string }>,
  reactionWrites: [] as Array<{ op: string, args: Record<string, unknown> }>,
  reactionError: null as { message: string } | null,
  topics: [] as string[],
  bindings: [] as Array<Record<string, unknown>>,
  handlers: [] as Handler[]
}

/** A miniature PostgREST: honours eq/lt/order/limit so paging is really tested. */
function messageChain() {
  const q = { group: null as string | null, lt: null as string | null, desc: false, limit: Number.POSITIVE_INFINITY }
  const result = () => {
    if (state.messageError) return Promise.resolve({ data: null, error: state.messageError })
    state.queries.push({ ...q })
    let rows = state.rows.filter((r) => r.group_id === q.group)
    if (q.lt) rows = rows.filter((r) => r.created_at < q.lt!)
    rows = [...rows].sort((a, b) => (q.desc
      ? b.created_at.localeCompare(a.created_at)
      : a.created_at.localeCompare(b.created_at)))
    return Promise.resolve({ data: rows.slice(0, q.limit), error: null })
  }
  const links: Record<string, unknown> = {
    eq: (column: string, value: string) => { if (column === 'group_id') q.group = value; return links },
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
  on: vi.fn((_type: string, opts: Record<string, unknown>, cb: Handler) => {
    state.bindings.push(opts)
    state.handlers.push(cb)
    return channelMock
  }),
  subscribe: vi.fn(() => channelMock)
}

function reactionTable() {
  return {
    select: () => ({
      in: (_column: string, ids: string[]) => Promise.resolve({
        data: state.reactions.filter((r) => ids.includes(r.message_id)),
        error: null
      })
    }),
    insert: (args: Record<string, unknown>) => {
      state.reactionWrites.push({ op: 'insert', args })
      return Promise.resolve({ error: state.reactionError })
    },
    delete: () => {
      const args: Record<string, unknown> = {}
      const links: Record<string, unknown> = {
        eq: (column: string, value: unknown) => { args[column] = value; return links },
        then: (...rest: Parameters<Promise<unknown>['then']>) => {
          state.reactionWrites.push({ op: 'delete', args })
          return Promise.resolve({ error: state.reactionError }).then(...rest)
        }
      }
      return links
    }
  }
}

const client = {
  from: vi.fn((table: string) => (table === 'dm_group_message_reactions'
    ? reactionTable()
    : { select: () => (table === 'profiles' ? profileChain() : messageChain()) })),
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: state.rpcError ? null : state.rpcData, error: state.rpcError })
  }),
  channel: vi.fn((topic: string) => {
    state.topics.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn(),
  storage: {
    from: () => ({
      remove: (paths: string[]) => { state.removedFiles.push(paths); return Promise.resolve({ error: null }) }
    })
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

const BASE = Date.UTC(2026, 6, 30, 0, 0, 0)

/** `count` messages in `group`, oldest first, one minute apart. */
function history(count: number, group = 'g1', sender = 'peer-a'): MessageRow[] {
  return Array.from({ length: count }, (_unused, i) => ({
    id: `m${i + 1}`,
    group_id: group,
    sender_id: sender,
    body: `line ${i + 1}`,
    created_at: new Date(BASE + i * 60_000).toISOString()
  }))
}

let api: ReturnType<typeof useDmGroupChat>

function mountChat(groupId = 'g1'): VueWrapper {
  const Harness = defineComponent({
    setup() {
      api = useDmGroupChat(groupId)
      return () => null
    }
  })
  return mount(Harness)
}

/** Fire the realtime INSERT handler, then let the async append settle. */
async function emitInsert(row: MessageRow): Promise<void> {
  for (const cb of state.handlers) cb({ new: row })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('useDmGroupChat', () => {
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
    state.rpcData = 'm-sent'
    state.rpcError = null
    state.removedFiles = []
    state.reactions = []
    state.reactionWrites = []
    state.reactionError = null
    state.topics = []
    state.bindings = []
    state.handlers = []
    authMock.userId.value = 'viewer-1'
    vi.clearAllMocks()
  })

  it('opens on the NEWEST page of history, handed back oldest-first', async () => {
    state.rows = history(60)
    mountChat()
    await api.load()

    expect(state.queries).toEqual([{ group: 'g1', lt: null, desc: true, limit: 51 }])
    expect(api.messages.value).toHaveLength(50)
    expect(api.messages.value[0]!.id).toBe('m11')
    expect(api.messages.value.at(-1)!.id).toBe('m60') // the newest is on screen
    expect(api.hasMore.value).toBe(true)
    expect(api.loading.value).toBe(false)
    expect(api.error.value).toBeNull()
  })

  it('a page shorter than the window means there is nothing older', async () => {
    state.rows = history(3)
    mountChat()
    await api.load()

    expect(api.messages.value.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(api.hasMore.value).toBe(false)
  })

  it('a failed read becomes an error, never a thread that looks empty', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()

    state.messageError = { message: 'permission denied' }
    await api.load()

    expect(api.error.value).toBe('permission denied')
    expect(api.messages.value).toHaveLength(2) // NOT wiped to "no messages yet"
    expect(api.loading.value).toBe(false)

    // A failure with no message still has to read as a failure.
    state.messageError = { message: '' }
    await api.load()
    expect(api.error.value).toBe('failed')
  })

  it('resolves each sender once, caching the misses so a deleted account is not re-queried', async () => {
    state.rows = [...history(1, 'g1', 'peer-a'), ...history(1, 'g1', 'ghost').map((r) => ({
      ...r,
      id: 'm-ghost',
      created_at: new Date(BASE + 60_000).toISOString()
    }))]
    mountChat()
    await api.load()

    expect(state.profileQueries).toEqual([['peer-a', 'ghost']])
    expect(api.messages.value[0]!.sender).toEqual({ username: 'ada', display_name: 'Ada', avatar_url: null })
    expect(api.messages.value[1]!.sender).toBeNull()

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
    expect(api.messages.value.at(-1)!.id).toBe('m120') // the newest never moved
    expect(api.hasMore.value).toBe(true)
    expect(state.queries[1]).toEqual({ group: 'g1', lt: api.messages.value[50]!.createdAt, desc: true, limit: 51 })

    await api.loadOlder()
    expect(api.messages.value).toHaveLength(120)
    expect(api.messages.value[0]!.id).toBe('m1')
    expect(api.hasMore.value).toBe(false)

    // Exhausted: no further query is issued.
    await api.loadOlder()
    expect(state.queries).toHaveLength(3)
    expect(api.loadingMore.value).toBe(false)
  })

  it('loadOlder settles hasMore when the older page comes back empty', async () => {
    // A burst written in the same instant: the +1 row promises more history, but
    // paging by a strict `created_at <` cursor cannot reach past it.
    const stamp = new Date(BASE).toISOString()
    state.rows = history(51).map((r) => ({ ...r, created_at: stamp }))
    mountChat()
    await api.load()
    expect(api.hasMore.value).toBe(true)

    await api.loadOlder()

    expect(api.hasMore.value).toBe(false)
    expect(api.messages.value).toHaveLength(50)
    expect(api.loadingMore.value).toBe(false)
  })

  it('loadOlder does nothing before the thread has ever loaded', async () => {
    state.rows = history(120)
    mountChat()

    await api.loadOlder()
    expect(state.queries).toEqual([])
  })

  it('loadOlder surfaces its own failure without dropping what is on screen', async () => {
    state.rows = history(120)
    mountChat()
    await api.load()

    state.messageError = { message: 'gone' }
    await api.loadOlder()

    expect(api.error.value).toBe('gone')
    expect(api.messages.value).toHaveLength(50)
    expect(api.loadingMore.value).toBe(false)
  })

  it('send refuses an empty body and a signed-out viewer, without calling the RPC', async () => {
    mountChat()

    expect(await api.send('   ')).toEqual({ error: 'empty' })

    authMock.userId.value = null
    expect(await api.send('hello')).toEqual({ error: 'notSignedIn' })
    expect(state.rpcCalls).toEqual([])
  })

  it('send posts the trimmed body through the RPC and shows it immediately', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()

    const result = await api.send('  hey team  ')

    expect(result).toEqual({})
    expect(state.rpcCalls).toEqual([{ fn: 'send_dm_group_message', args: { p_group: 'g1', p_body: 'hey team' } }])
    const sent = api.messages.value.at(-1)!
    expect(sent.id).toBe('m-sent')
    expect(sent.senderId).toBe('viewer-1')
    expect(sent.body).toBe('hey team')
    expect(sent.sender?.username).toBe('me')
    expect(api.sending.value).toBe(false)
  })

  it('send reports a failure and leaves the thread untouched', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()

    state.rpcError = { message: 'rate_limited' }
    expect(await api.send('hey')).toEqual({ error: 'failed' })
    expect(api.messages.value).toHaveLength(2)

    // A silent RPC (no id back) is a failure too — nothing may be appended.
    state.rpcError = null
    state.rpcData = null
    expect(await api.send('hey')).toEqual({ error: 'failed' })
    expect(api.messages.value).toHaveLength(2)
    expect(api.sending.value).toBe(false)
  })

  it('a realtime echo of the message send() already appended does not duplicate it', async () => {
    state.rows = history(2)
    mountChat()
    await api.load()
    api.startRealtime()
    await api.send('hey')
    expect(api.messages.value).toHaveLength(3)

    const echo: MessageRow = {
      id: 'm-sent',
      group_id: 'g1',
      sender_id: 'viewer-1',
      body: 'hey',
      created_at: new Date(BASE + 999_000).toISOString()
    }
    await emitInsert(echo)
    expect(api.messages.value).toHaveLength(3)

    await emitInsert({ ...echo, id: 'm-peer', sender_id: 'peer-a', body: 'hi' })
    expect(api.messages.value).toHaveLength(4)
    expect(api.messages.value.at(-1)!.sender?.username).toBe('ada')
  })

  it('subscribes filtered to this group and releases the channel when the thread unmounts', () => {
    const wrapper = mountChat('g-42')
    api.startRealtime()

    expect(state.topics[0]).toMatch(/^dm-group-chat-g-42-\d+$/)
    expect(state.bindings[0]).toEqual({
      event: 'INSERT',
      schema: 'public',
      table: 'dm_group_messages',
      filter: 'group_id=eq.g-42'
    })

    // Re-subscribing must drop the old channel and take a fresh topic.
    api.startRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(state.topics[0]).not.toBe(state.topics[1])

    wrapper.unmount()
    expect(client.removeChannel).toHaveBeenCalledTimes(2)
  })

  it('edits and deletes in place, and a member\'s change arrives live', async () => {
    state.rows = history(3)
    mountChat()
    await api.load()
    api.startRealtime()
    expect(state.bindings[1]).toEqual({
      event: 'UPDATE', schema: 'public', table: 'dm_group_messages', filter: 'group_id=eq.g1'
    })

    state.rpcData = { ...state.rows[0], body: 'fixed', edited_at: 'e1' }
    await expect(api.edit('m1', ' fixed ')).resolves.toEqual({})
    expect(state.rpcCalls.at(-1)).toEqual({ fn: 'edit_dm_group_message', args: { p_message: 'm1', p_body: 'fixed' } })
    expect(api.messages.value[0]).toMatchObject({ body: 'fixed', editedAt: 'e1' })

    state.rpcData = { hidden: true, paths: [] }
    await api.remove('m2', false)
    expect(api.messages.value.map((m) => m.id)).toEqual(['m1', 'm3'])

    state.rpcData = { deleted: true, paths: ['g/g1/viewer-1/v.mp4'] }
    await api.remove('m1', true)
    expect(api.messages.value[0]).toMatchObject({ body: '', attachments: [] })
    expect(api.messages.value[0]!.deletedAt).toBeTruthy()
    expect(state.removedFiles).toEqual([['g/g1/viewer-1/v.mp4']])

    state.handlers[1]!({ new: { ...state.rows[2], body: 'changed', edited_at: 'e3' } })
    expect(api.messages.value[1]).toMatchObject({ body: 'changed', editedAt: 'e3' })
  })

  it('loads reactions with the thread and toggles the viewer\'s own optimistically (0183)', async () => {
    state.rows = history(2)
    state.reactions = [{ message_id: 'm1', group_id: 'g1', user_id: 'peer-a', emoji: '👍' }]
    mountChat()
    await api.load()
    expect(api.reactions.value.m1).toEqual([{ message_id: 'm1', group_id: 'g1', user_id: 'peer-a', emoji: '👍' }])

    await expect(api.toggleReaction('m2', '❤️')).resolves.toEqual({})
    expect(state.reactionWrites.at(-1)).toEqual({
      op: 'insert', args: { message_id: 'm2', group_id: 'g1', user_id: 'viewer-1', emoji: '❤️' }
    })
    expect(api.reactions.value.m2).toHaveLength(1)

    await api.toggleReaction('m2', '❤️')
    expect(state.reactionWrites.at(-1)).toEqual({
      op: 'delete', args: { message_id: 'm2', user_id: 'viewer-1', emoji: '❤️' }
    })
    expect(api.reactions.value.m2).toEqual([])

    // A refused write rolls the optimistic change back.
    state.reactionError = { message: 'rate_limited' }
    await expect(api.toggleReaction('m1', '🔥')).resolves.toEqual({ error: 'failed' })
    expect(api.reactions.value.m1!.map((r) => r.emoji)).toEqual(['👍'])
  })

  it('applies other members\' reactions live, ignoring other groups', async () => {
    state.rows = history(1)
    mountChat()
    await api.load()
    api.startRealtime()
    const insertAt = state.bindings.findIndex((b) => b.table === 'dm_group_message_reactions' && b.event === 'INSERT')
    const deleteAt = state.bindings.findIndex((b) => b.table === 'dm_group_message_reactions' && b.event === 'DELETE')
    expect(state.bindings[insertAt]).toMatchObject({ filter: 'group_id=eq.g1' })

    const row = { message_id: 'm1', group_id: 'g1', user_id: 'peer-a', emoji: '🎉' }
    state.handlers[insertAt]!({ new: row })
    expect(api.reactions.value.m1).toHaveLength(1)
    state.handlers[deleteAt]!({ old: { ...row, group_id: 'other' } } as never)
    expect(api.reactions.value.m1).toHaveLength(1)
    state.handlers[deleteAt]!({ old: row } as never)
    expect(api.reactions.value.m1).toEqual([])
  })

  it('stopRealtime is safe when nothing was ever subscribed', () => {
    mountChat()
    api.stopRealtime()
    expect(client.removeChannel).not.toHaveBeenCalled()
  })
})
