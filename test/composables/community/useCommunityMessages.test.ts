// @vitest-environment node
//
// useCommunityMessages: one 1:1 DM thread.
//
// Four things in here are load-bearing enough that a silent regression is worse
// than a crash, and each has a comment in the source marking it:
//
//  • Paging reads the NEWEST page first and flips it. Ordering ascending with a
//    LIMIT hands back the OLDEST N, so any thread past the page size opened on
//    ancient history. The mock below honours the recorded order/lt/limit for
//    real, so flipping the direction fails these tests.
//  • markRead writes through the recipient-only UPDATE policy — scoped to
//    (recipient = me, sender = peer, read_at is null) — and must be a no-op when
//    nothing is unread, or every render re-writes the peer's rows.
//  • The typing channel's topic is the SORTED pair key, so both peers land on
//    the same broadcast topic; pings are throttled and expire on a TTL.
//  • Reactions sit on their own channel and every DB touch is guarded, so a
//    not-yet-migrated table degrades to "no reactions" instead of breaking the
//    message stream.
//
// Node environment: the composable mounts nothing and needs no DOM, and the Nuxt
// auto-import transform still runs, so mockNuxtImport works without a Nuxt boot.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCommunityMessages, type DirectMessage } from '~/composables/community/useCommunityMessages'

type Handler = (payload: { new?: unknown, payload?: unknown }) => void

interface ChannelRec {
  topic: string
  bindings: Array<{ type: string, opts: Record<string, unknown> }>
  handlers: Handler[]
  sends: Array<Record<string, unknown>>
}

const { authMock } = vi.hoisted(() => ({
  authMock: { userId: { value: 'viewer-1' as string | null } }
}))

const state = {
  rows: [] as DirectMessage[],
  messageError: null as { message: string } | null,
  queries: [] as Array<{ or: string, lt: string | null, desc: boolean, limit: number }>,
  updates: [] as Array<{ values: Record<string, unknown>, filters: Record<string, unknown>, nulls: string[] }>,
  reactionRows: [] as Array<{ message_id: string, user_id: string, emoji: string }>,
  reactionSelectError: null as { message: string } | null,
  reactionWriteError: null as { message: string } | null,
  /** Simulates the table not existing yet (pre-0041): `from()` itself throws. */
  reactionTableMissing: false,
  reactionWrites: [] as Array<{ op: 'insert' | 'delete', payload: Record<string, unknown> }>,
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  rpcData: null as unknown,
  removedFiles: [] as string[][],
  rpcError: null as { message: string } | null,
  channels: [] as ChannelRec[]
}

/** Rebuild the pair the `.or()` describes, so a wrong filter returns nothing. */
function pairsFrom(or: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  const re = /sender_id\.eq\.([^,]+),recipient_id\.eq\.([^)]+)/g
  let match = re.exec(or)
  while (match) {
    pairs.push([match[1]!, match[2]!])
    match = re.exec(or)
  }
  return pairs
}

/** A miniature PostgREST over state.rows honouring or/lt/order/limit. */
function messageSelectChain() {
  const q = { or: '', lt: null as string | null, desc: false, limit: Number.POSITIVE_INFINITY }
  const result = () => {
    if (state.messageError) return Promise.resolve({ data: null, error: state.messageError })
    state.queries.push({ ...q })
    const pairs = pairsFrom(q.or)
    let rows = state.rows.filter((r) => pairs.some(([s, t]) => r.sender_id === s && r.recipient_id === t))
    if (q.lt) rows = rows.filter((r) => r.created_at < q.lt!)
    rows = [...rows].sort((a, b) => (q.desc
      ? b.created_at.localeCompare(a.created_at)
      : a.created_at.localeCompare(b.created_at)))
    return Promise.resolve({ data: rows.slice(0, q.limit), error: null })
  }
  const links: Record<string, unknown> = {
    or: (filter: string) => { q.or = filter; return links },
    lt: (_column: string, value: string) => { q.lt = value; return links },
    order: (_column: string, opts?: { ascending?: boolean }) => { q.desc = opts?.ascending === false; return links },
    limit: (n: number) => { q.limit = n; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function messageUpdateChain(values: Record<string, unknown>) {
  const filters: Record<string, unknown> = {}
  const nulls: string[] = []
  state.updates.push({ values, filters, nulls })
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return links },
    is: (column: string, _value: unknown) => { nulls.push(column); return links },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ error: null }).then(...args)
  }
  return links
}

function reactionSelectChain() {
  return {
    in: (_column: string, ids: string[]) => Promise.resolve({
      data: state.reactionSelectError ? null : state.reactionRows.filter((r) => ids.includes(r.message_id)),
      error: state.reactionSelectError
    })
  }
}

function reactionWriteChain(op: 'insert' | 'delete', payload: Record<string, unknown>) {
  state.reactionWrites.push({ op, payload })
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { payload[column] = value; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ error: state.reactionWriteError }).then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => {
    if (table === 'dm_message_reactions') {
      if (state.reactionTableMissing) throw new Error('relation "dm_message_reactions" does not exist')
      return {
        select: () => reactionSelectChain(),
        insert: (values: Record<string, unknown>) => reactionWriteChain('insert', { ...values }),
        delete: () => reactionWriteChain('delete', {})
      }
    }
    return {
      select: () => messageSelectChain(),
      update: (values: Record<string, unknown>) => messageUpdateChain(values)
    }
  }),
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    state.rpcCalls.push({ fn, args })
    return Promise.resolve({ data: state.rpcError ? null : state.rpcData, error: state.rpcError })
  }),
  channel: vi.fn((topic: string) => {
    const rec: ChannelRec = { topic, bindings: [], handlers: [], sends: [] }
    const channel = {
      on: (type: string, opts: Record<string, unknown>, cb: Handler) => {
        rec.bindings.push({ type, opts })
        rec.handlers.push(cb)
        return channel
      },
      subscribe: () => channel,
      send: (msg: Record<string, unknown>) => { rec.sends.push(msg); return Promise.resolve('ok') }
    }
    state.channels.push(rec)
    return channel
  }),
  removeChannel: vi.fn(),
  storage: {
    from: (bucket: string) => ({
      remove: (paths: string[]) => {
        if (bucket === 'dm-media') state.removedFiles.push(paths)
        return Promise.resolve({ error: null })
      }
    })
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

const BASE = Date.UTC(2026, 6, 30, 0, 0, 0)

function message(over: Partial<DirectMessage> & { id: string }): DirectMessage {
  return {
    conversation_id: 'c1',
    sender_id: 'peer-a',
    recipient_id: 'viewer-1',
    body: `line ${over.id}`,
    read_at: null,
    created_at: new Date(BASE).toISOString(),
    ...over
  }
}

/** `count` inbound messages from `peer`, oldest first, one minute apart. */
function history(count: number, peer = 'peer-a'): DirectMessage[] {
  return Array.from({ length: count }, (_unused, i) => message({
    id: `m${i + 1}`,
    sender_id: peer,
    recipient_id: 'viewer-1',
    read_at: new Date(BASE).toISOString(),
    created_at: new Date(BASE + i * 60_000).toISOString()
  }))
}

function channelBy(prefix: string): ChannelRec {
  const rec = state.channels.find((c) => c.topic.startsWith(prefix))
  if (!rec) throw new Error(`no channel with topic prefix ${prefix}; got ${state.channels.map((c) => c.topic).join()}`)
  return rec
}

function flush(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}

describe('useCommunityMessages', () => {
  beforeEach(() => {
    state.rows = []
    state.messageError = null
    state.queries = []
    state.updates = []
    state.reactionRows = []
    state.reactionSelectError = null
    state.reactionWriteError = null
    state.reactionTableMissing = false
    state.reactionWrites = []
    state.rpcCalls = []
    state.rpcData = null
    state.rpcError = null
    state.removedFiles = []
    state.channels = []
    authMock.userId.value = 'viewer-1'
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens on the NEWEST page of history, handed back oldest-first', async () => {
    state.rows = history(60)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(state.queries[0]).toMatchObject({ desc: true, limit: 51, lt: null })
    // Both directions of the pair, or half the thread disappears.
    expect(state.queries[0]!.or).toBe(
      'and(sender_id.eq.viewer-1,recipient_id.eq.peer-a),and(sender_id.eq.peer-a,recipient_id.eq.viewer-1)'
    )
    expect(chat.messages.value).toHaveLength(50)
    expect(chat.messages.value[0]!.id).toBe('m11')
    expect(chat.messages.value.at(-1)!.id).toBe('m60') // the newest is on screen
    expect(chat.hasMore.value).toBe(true)
    expect(chat.peerId.value).toBe('peer-a')
    expect(chat.loading.value).toBe(false)
    expect(chat.error.value).toBeNull()
  })

  it('a page shorter than the window means there is nothing older', async () => {
    state.rows = history(3)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(chat.messages.value.map((m) => m.id)).toEqual(['m1', 'm2', 'm3'])
    expect(chat.hasMore.value).toBe(false)
  })

  it('switching peers clears the old thread before the new read, and surfaces a failure', async () => {
    state.rows = history(3)
    state.reactionRows = [{ message_id: 'm1', user_id: 'peer-a', emoji: '🔥' }]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    expect(chat.messages.value).toHaveLength(3)
    expect(chat.reactions.value.m1).toHaveLength(1)

    state.messageError = { message: 'permission denied' }
    await chat.loadFor('peer-b')

    expect(chat.peerId.value).toBe('peer-b')
    expect(chat.messages.value).toEqual([])
    expect(chat.reactions.value).toEqual({})
    expect(chat.peerTyping.value).toBe(false)
    expect(chat.hasMore.value).toBe(false)
    expect(chat.error.value).toBe('permission denied')
    expect(chat.loading.value).toBe(false)
  })

  it('signed out: the thread is cleared and no query is made', async () => {
    state.rows = history(3)
    authMock.userId.value = null
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(chat.peerId.value).toBe('peer-a')
    expect(chat.messages.value).toEqual([])
    expect(state.queries).toEqual([])
    expect(chat.loading.value).toBe(false)
  })

  it('markRead patches only the viewer inbound unread rows, once, through the recipient policy', async () => {
    state.rows = [
      message({ id: 'in-unread-1', sender_id: 'peer-a', recipient_id: 'viewer-1', read_at: null }),
      message({ id: 'in-unread-2', sender_id: 'peer-a', recipient_id: 'viewer-1', read_at: null, created_at: new Date(BASE + 1000).toISOString() }),
      message({ id: 'in-read', sender_id: 'peer-a', recipient_id: 'viewer-1', read_at: new Date(BASE).toISOString(), created_at: new Date(BASE + 2000).toISOString() }),
      message({ id: 'out', sender_id: 'viewer-1', recipient_id: 'peer-a', read_at: null, created_at: new Date(BASE + 3000).toISOString() })
    ]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(state.updates).toHaveLength(1)
    const write = state.updates[0]!
    expect(write.filters).toEqual({ recipient_id: 'viewer-1', sender_id: 'peer-a' })
    expect(write.nulls).toEqual(['read_at'])
    expect(typeof write.values.read_at).toBe('string')

    const byId = new Map(chat.messages.value.map((m) => [m.id, m]))
    expect(byId.get('in-unread-1')!.read_at).toBe(write.values.read_at)
    expect(byId.get('in-unread-2')!.read_at).toBe(write.values.read_at)
    // The viewer's own outbound message is the PEER's to mark read, not ours.
    expect(byId.get('out')!.read_at).toBeNull()

    // Nothing unread left → no second write on the next render/poll.
    await chat.markRead()
    expect(state.updates).toHaveLength(1)
  })

  it('markRead does nothing before a peer is chosen or while signed out', async () => {
    const chat = useCommunityMessages()
    await chat.markRead()
    expect(state.updates).toEqual([])

    state.rows = [message({ id: 'in', read_at: null })]
    await chat.loadFor('peer-a')
    state.updates = []
    authMock.userId.value = null
    await chat.markRead()
    expect(state.updates).toEqual([])
  })

  it('send refuses an empty body and a signed-out viewer, without calling the RPC', async () => {
    const chat = useCommunityMessages()

    // No peer selected yet.
    expect(await chat.send('hello')).toEqual({ error: 'empty' })

    await chat.loadFor('peer-a')
    expect(await chat.send('   ')).toEqual({ error: 'empty' })

    authMock.userId.value = null
    expect(await chat.send('hello')).toEqual({ error: 'notSignedIn' })
    expect(state.rpcCalls).toEqual([])
  })

  it('send posts the trimmed body and shows the row the RPC hands back', async () => {
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    state.rpcData = message({
      id: 'm-sent',
      sender_id: 'viewer-1',
      recipient_id: 'peer-a',
      body: 'hey',
      created_at: new Date(BASE + 5000).toISOString()
    })
    const result = await chat.send('  hey  ')

    expect(result).toEqual({})
    expect(state.rpcCalls).toEqual([{ fn: 'send_direct_message', args: { p_recipient: 'peer-a', p_body: 'hey' } }])
    expect(chat.messages.value.map((m) => m.id)).toEqual(['m-sent'])
    expect(chat.sending.value).toBe(false)
  })

  it('send surfaces the rule the RPC raised, and falls back when it says nothing', async () => {
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    state.rpcError = { message: ' not_permitted ' }
    expect(await chat.send('hey')).toEqual({ error: 'not_permitted' })

    state.rpcError = { message: '   ' }
    expect(await chat.send('hey')).toEqual({ error: 'failed' })
    expect(chat.messages.value).toEqual([])
    expect(chat.sending.value).toBe(false)
  })

  it('loadOlder walks back a page at a time and stops at the start of history', async () => {
    state.rows = history(120)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    expect(chat.messages.value[0]!.id).toBe('m71')

    await chat.loadOlder()
    expect(chat.messages.value).toHaveLength(100)
    expect(chat.messages.value[0]!.id).toBe('m21')
    expect(chat.messages.value.at(-1)!.id).toBe('m120')
    expect(state.queries.at(-1)!.lt).toBe(chat.messages.value[50]!.created_at)
    expect(chat.hasMore.value).toBe(true)

    await chat.loadOlder()
    expect(chat.messages.value).toHaveLength(120)
    expect(chat.messages.value[0]!.id).toBe('m1')
    expect(chat.hasMore.value).toBe(false)

    const issued = state.queries.length
    await chat.loadOlder()
    expect(state.queries).toHaveLength(issued)
    expect(chat.loadingMore.value).toBe(false)
  })

  it('loadOlder does nothing before the thread has loaded, and surfaces its own failure', async () => {
    state.rows = history(120)
    const chat = useCommunityMessages()

    await chat.loadOlder()
    expect(state.queries).toEqual([])

    await chat.loadFor('peer-a')
    state.messageError = { message: 'gone' }
    await chat.loadOlder()
    expect(chat.error.value).toBe('gone')
    expect(chat.messages.value).toHaveLength(50)
    expect(chat.loadingMore.value).toBe(false)
  })

  it('reactions load grouped by message, and a table that is not there yet stays empty', async () => {
    state.rows = history(2)
    state.reactionRows = [
      { message_id: 'm1', user_id: 'viewer-1', emoji: '🔥' },
      { message_id: 'm1', user_id: 'peer-a', emoji: '🔥' },
      { message_id: 'm2', user_id: 'peer-a', emoji: '👍' }
    ]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(chat.reactions.value.m1).toHaveLength(2)
    expect(chat.reactions.value.m2!.map((r) => r.emoji)).toEqual(['👍'])

    // The pre-migration shape: the table simply is not there.
    state.reactionTableMissing = true
    await chat.loadFor('peer-a')
    expect(chat.reactions.value).toEqual({})
    expect(chat.messages.value).toHaveLength(2) // …and the thread still loaded

    // A read error is swallowed the same way rather than blanking the thread.
    state.reactionTableMissing = false
    state.reactionSelectError = { message: 'nope' }
    await chat.loadFor('peer-a')
    expect(chat.reactions.value).toEqual({})
    expect(chat.messages.value).toHaveLength(2)
  })

  it('toggleReaction adds then removes the viewer own emoji, scoped to them', async () => {
    state.rows = history(1)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    expect(await chat.toggleReaction('m1', '🔥')).toEqual({})
    expect(state.reactionWrites[0]).toEqual({
      op: 'insert',
      payload: { message_id: 'm1', user_id: 'viewer-1', emoji: '🔥' }
    })
    expect(chat.reactions.value.m1).toEqual([{ message_id: 'm1', user_id: 'viewer-1', emoji: '🔥' }])

    // A different emoji is a second reaction, not a toggle of the first.
    expect(await chat.toggleReaction('m1', '👍')).toEqual({})
    expect(chat.reactions.value.m1).toHaveLength(2)

    expect(await chat.toggleReaction('m1', '🔥')).toEqual({})
    expect(state.reactionWrites.at(-1)).toEqual({
      op: 'delete',
      payload: { message_id: 'm1', user_id: 'viewer-1', emoji: '🔥' }
    })
    expect(chat.reactions.value.m1!.map((r) => r.emoji)).toEqual(['👍'])
  })

  it('toggleReaction reports a write failure and refuses while signed out', async () => {
    state.rows = history(1)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    state.reactionWriteError = { message: 'denied' }
    expect(await chat.toggleReaction('m1', '🔥')).toEqual({ error: 'failed' })
    expect(chat.reactions.value.m1).toBeUndefined()

    // Removing one can fail too — the emoji must stay on screen, not vanish
    // locally while the row is still in the table.
    state.reactionWriteError = null
    await chat.toggleReaction('m1', '🔥')
    state.reactionWriteError = { message: 'denied' }
    expect(await chat.toggleReaction('m1', '🔥')).toEqual({ error: 'failed' })
    expect(chat.reactions.value.m1).toHaveLength(1)

    // A missing table must not throw out of the handler either.
    state.reactionWriteError = null
    state.reactionTableMissing = true
    expect(await chat.toggleReaction('m1', '🔥')).toEqual({ error: 'failed' })

    state.reactionTableMissing = false
    authMock.userId.value = null
    expect(await chat.toggleReaction('m1', '🔥')).toEqual({ error: 'notSignedIn' })
  })

  it('startRealtime opens the three channels, sharing the typing topic with the peer', async () => {
    authMock.userId.value = 'zeta'
    const chat = useCommunityMessages()
    await chat.loadFor('alpha')
    chat.startRealtime()

    expect(state.channels.map((c) => c.topic)).toEqual([
      expect.stringMatching(/^community-dm-\d+$/),
      // Sorted pair key: both peers must compute the SAME topic.
      'dm-typing-alpha-zeta',
      expect.stringMatching(/^dm-reactions-\d+$/)
    ])

    const messages = channelBy('community-dm-')
    expect(messages.bindings[0]!.opts).toEqual({
      event: 'INSERT', schema: 'public', table: 'dm_messages', filter: 'recipient_id=eq.zeta'
    })
    expect(messages.bindings[1]!.opts).toEqual({
      event: 'UPDATE', schema: 'public', table: 'dm_messages', filter: 'sender_id=eq.zeta'
    })
    // The peer's edits and deletes (0155).
    expect(messages.bindings[2]!.opts).toEqual({
      event: 'UPDATE', schema: 'public', table: 'dm_messages', filter: 'recipient_id=eq.zeta'
    })
    expect(channelBy('dm-reactions-').bindings[0]!.opts).toEqual({
      event: '*', schema: 'public', table: 'dm_message_reactions'
    })
  })

  it('startRealtime does nothing before a peer is chosen', () => {
    const chat = useCommunityMessages()
    chat.startRealtime()
    expect(state.channels).toEqual([])
  })

  it('an incoming message from the peer lands, clears typing and is marked read', async () => {
    state.rows = history(2)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()
    state.updates = []

    const inserts = channelBy('community-dm-').handlers[0]!
    // Someone else's message must not leak into this thread.
    inserts({ new: message({ id: 'other', sender_id: 'peer-z', recipient_id: 'viewer-1' }) })
    await flush()
    expect(chat.messages.value).toHaveLength(2)
    expect(state.updates).toEqual([])

    const typing = channelBy('dm-typing-').handlers[0]!
    typing({ payload: { from: 'peer-a' } })
    expect(chat.peerTyping.value).toBe(true)

    inserts({
      new: message({ id: 'm-live', sender_id: 'peer-a', recipient_id: 'viewer-1', read_at: null, created_at: new Date(BASE + 999_000).toISOString() })
    })
    await flush()

    expect(chat.messages.value.map((m) => m.id)).toEqual(['m1', 'm2', 'm-live'])
    expect(chat.peerTyping.value).toBe(false)
    expect(state.updates).toHaveLength(1)

    // The same row arriving twice must not duplicate the bubble.
    inserts({ new: message({ id: 'm-live', sender_id: 'peer-a', recipient_id: 'viewer-1' }) })
    await flush()
    expect(chat.messages.value).toHaveLength(3)
  })

  it('the peer reading our message lights Seen up, and another thread cannot touch it', async () => {
    state.rows = [
      message({ id: 'out', sender_id: 'viewer-1', recipient_id: 'peer-a', read_at: null })
    ]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()

    const updates = channelBy('community-dm-').handlers[1]!
    updates({ new: message({ id: 'out', sender_id: 'viewer-1', recipient_id: 'peer-z', read_at: 'nope' }) })
    expect(chat.messages.value[0]!.read_at).toBeNull()

    updates({ new: message({ id: 'out', sender_id: 'viewer-1', recipient_id: 'peer-a', read_at: '2026-07-30T09:00:00.000Z' }) })
    expect(chat.messages.value[0]!.read_at).toBe('2026-07-30T09:00:00.000Z')

    // An update for a message this page never loaded is simply ignored.
    updates({ new: message({ id: 'unknown', sender_id: 'viewer-1', recipient_id: 'peer-a', read_at: 'x' }) })
    expect(chat.messages.value).toHaveLength(1)
  })

  it('edit sends the trimmed text and shows the row the RPC hands back', async () => {
    state.rows = [message({ id: 'out', sender_id: 'viewer-1', recipient_id: 'peer-a', body: 'teh' })]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    state.rpcData = { ...state.rows[0], body: 'the', edited_at: '2026-07-30T00:01:00.000Z' }

    await expect(chat.edit('out', '  the ')).resolves.toEqual({})
    expect(state.rpcCalls.at(-1)).toEqual({ fn: 'edit_direct_message', args: { p_message: 'out', p_body: 'the' } })
    expect(chat.messages.value[0]).toMatchObject({ body: 'the', edited_at: '2026-07-30T00:01:00.000Z' })

    state.rpcError = { message: 'edit window has passed' }
    await expect(chat.edit('out', 'late')).resolves.toEqual({ error: 'edit window has passed' })
    await expect(chat.edit('out', '   ')).resolves.toEqual({ error: 'empty' })
  })

  it('delete for me drops the line; for everyone empties it and removes its files', async () => {
    state.rows = [
      message({ id: 'a', sender_id: 'peer-a', recipient_id: 'viewer-1' }),
      message({ id: 'b', sender_id: 'viewer-1', recipient_id: 'peer-a', attachments: [{ path: 'dm/x/viewer-1/p.jpg', kind: 'image' }] })
    ]
    state.reactionRows = [{ message_id: 'b', user_id: 'peer-a', emoji: '🔥' }]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    state.rpcData = { hidden: true, paths: [] }
    await chat.remove('a', false)
    expect(state.rpcCalls.at(-1)).toEqual({ fn: 'delete_direct_message', args: { p_message: 'a', p_for_everyone: false } })
    expect(chat.messages.value.map((m) => m.id)).toEqual(['b'])

    state.rpcData = { deleted: true, paths: ['dm/x/viewer-1/p.jpg'] }
    await chat.remove('b', true)
    expect(chat.messages.value[0]).toMatchObject({ id: 'b', body: '', attachments: [] })
    expect(chat.messages.value[0]!.deleted_at).toBeTruthy()
    expect(chat.reactions.value.b).toBeUndefined()
    expect(state.removedFiles).toEqual([['dm/x/viewer-1/p.jpg']])
  })

  it('the peer editing or taking back a message shows up live', async () => {
    state.rows = [message({ id: 'in', sender_id: 'peer-a', recipient_id: 'viewer-1', body: 'hi' })]
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()
    const peerUpdates = channelBy('community-dm-').handlers[2]!

    // Another thread's message never reaches this one.
    peerUpdates({ new: message({ id: 'in', sender_id: 'peer-z', recipient_id: 'viewer-1', body: 'forged' }) })
    expect(chat.messages.value[0]!.body).toBe('hi')

    peerUpdates({ new: message({ id: 'in', sender_id: 'peer-a', recipient_id: 'viewer-1', body: 'hello', edited_at: 'e' }) })
    expect(chat.messages.value[0]).toMatchObject({ body: 'hello', edited_at: 'e' })

    peerUpdates({ new: message({ id: 'in', sender_id: 'peer-a', recipient_id: 'viewer-1', body: '', deleted_at: 'd' }) })
    expect(chat.messages.value[0]).toMatchObject({ body: '', deleted_at: 'd' })
  })

  it('a reaction change on the shared channel re-reads the reaction map', async () => {
    state.rows = history(1)
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()
    expect(chat.reactions.value).toEqual({})

    state.reactionRows = [{ message_id: 'm1', user_id: 'peer-a', emoji: '🎉' }]
    channelBy('dm-reactions-').handlers[0]!({})
    await flush()

    expect(chat.reactions.value.m1).toHaveLength(1)
  })

  it('notifyTyping needs a live channel and pings at most once per interval', async () => {
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')

    // No channel yet: keystrokes are dropped rather than queued.
    chat.notifyTyping()
    expect(state.channels).toEqual([])

    chat.startRealtime()
    vi.useFakeTimers()
    const typing = channelBy('dm-typing-')

    chat.notifyTyping()
    expect(typing.sends).toEqual([{ type: 'broadcast', event: 'typing', payload: { from: 'viewer-1' } }])

    chat.notifyTyping()
    vi.advanceTimersByTime(1400)
    chat.notifyTyping()
    expect(typing.sends).toHaveLength(1)

    vi.advanceTimersByTime(200)
    chat.notifyTyping()
    expect(typing.sends).toHaveLength(2)

    // Signing out mid-thread stops the broadcast.
    authMock.userId.value = null
    vi.advanceTimersByTime(5000)
    chat.notifyTyping()
    expect(typing.sends).toHaveLength(2)
  })

  it('the peer typing indicator expires on its own and ignores anyone else', async () => {
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()
    vi.useFakeTimers()
    const typing = channelBy('dm-typing-').handlers[0]!

    typing({ payload: { from: 'peer-z' } })
    expect(chat.peerTyping.value).toBe(false)
    typing({ payload: {} })
    expect(chat.peerTyping.value).toBe(false)

    typing({ payload: { from: 'peer-a' } })
    expect(chat.peerTyping.value).toBe(true)

    vi.advanceTimersByTime(3400)
    typing({ payload: { from: 'peer-a' } }) // a fresh keystroke restarts the TTL
    vi.advanceTimersByTime(3400)
    expect(chat.peerTyping.value).toBe(true)

    vi.advanceTimersByTime(200)
    expect(chat.peerTyping.value).toBe(false)
  })

  it('stopRealtime releases all three channels and clears the typing state', async () => {
    const chat = useCommunityMessages()
    await chat.loadFor('peer-a')
    chat.startRealtime()
    channelBy('dm-typing-').handlers[0]!({ payload: { from: 'peer-a' } })
    expect(chat.peerTyping.value).toBe(true)

    chat.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(3)
    expect(chat.peerTyping.value).toBe(false)

    // Idempotent: a second teardown must not double-remove.
    chat.stopRealtime()
    expect(client.removeChannel).toHaveBeenCalledTimes(3)

    // …and re-subscribing takes fresh topics rather than re-adding listeners.
    chat.startRealtime()
    expect(state.channels).toHaveLength(6)
    expect(state.channels[0]!.topic).not.toBe(state.channels[3]!.topic)
  })
})
