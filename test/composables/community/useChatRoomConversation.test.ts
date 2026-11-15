// @vitest-environment happy-dom
//
// useChatRoomChat — conversation (0209): reactions toggled straight on the table (optimistic,
// rolled back when refused), replies that name their parent only when replying (older
// databases have no such parameter), edits, reply parents older than the loaded window, and
// the probe that tells the UI whether any of it exists yet.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { editError, reactionCountsOf, useChatRoomChat } from '~/composables/community/useChatRoomChat'

const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  parents: [] as Record<string, unknown>[],
  mine: [] as { message_id: string, emoji: string }[],
  inserts: [] as Record<string, unknown>[],
  deletes: [] as Record<string, unknown>[],
  writeError: null as null | { message: string },
  rpc: vi.fn()
}))

function messages() {
  const c: Record<string, unknown> = {}
  let ids: string[] | null = null
  for (const m of ['select', 'eq', 'order', 'limit', 'lt', 'not', 'is']) c[m] = () => c
  c.in = (_col: string, values: string[]) => { ids = values; return c }
  c.then = (resolve: (v: unknown) => void) => resolve({
    data: ids ? db.parents.filter((p) => ids!.includes(p.id as string)) : db.rows,
    error: null
  })
  return c
}

function reactions() {
  return {
    select: () => {
      const c: Record<string, unknown> = {}
      c.eq = () => c
      c.in = () => Promise.resolve({ data: db.mine, error: null })
      return c
    },
    insert: async (row: Record<string, unknown>) => { db.inserts.push(row); return { error: db.writeError } },
    delete: () => {
      const filters: Record<string, unknown> = {}
      const c = { eq: (k: string, v: unknown) => { filters[k] = v; return filters.emoji !== undefined ? (db.deletes.push(filters), Promise.resolve({ error: db.writeError })) : c } }
      return c
    }
  }
}

const client = {
  from: (table: string) => {
    if (table === 'chat_room_message_reactions') return reactions()
    if (table === 'profiles') return { select: () => ({ in: async () => ({ data: [], error: null }) }) }
    return messages()
  },
  rpc: db.rpc,
  channel: () => ({ on() { return this }, subscribe() { return this } }),
  removeChannel: vi.fn()
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))

const row = (over: Record<string, unknown> = {}) => ({
  id: 'm1', room_id: 'r1', sender_id: 'peer', kind: 'text', body: 'hello', media_url: null, media_meta: null,
  created_at: '2026-11-14T10:00:00Z', deleted_at: null, reply_to_id: null, edited_at: null, reaction_counts: {}, ...over
})

let chat: ReturnType<typeof useChatRoomChat>
function mountChat() {
  mount(defineComponent({ setup() { chat = useChatRoomChat('r1'); return () => null } }))
}

beforeEach(() => {
  db.rows = []
  db.parents = []
  db.mine = []
  db.inserts = []
  db.deletes = []
  db.writeError = null
  db.rpc.mockReset().mockResolvedValue({ data: null, error: null })
})

describe('pure helpers', () => {
  it('reads reaction counts, tolerating a database without them', () => {
    expect(reactionCountsOf({ reaction_counts: { '👍': 2, '🔥': 0, x: 'nope' } })).toEqual({ '👍': 2 })
    expect(reactionCountsOf({})).toEqual({})
    expect(reactionCountsOf({ reaction_counts: [1] })).toEqual({})
  })

  it('names edit refusals', () => {
    expect(editError({ message: 'edit_window_passed' })).toBe('editWindow')
    expect(editError({ message: 'not_editable' })).toBe('notEditable')
    expect(editError({ message: 'muted' })).toBe('muted')
    expect(editError(null)).toBe('failed')
  })
})

describe('useChatRoomChat — conversation', () => {
  it('knows the database has conversation features, and which reactions are the viewer\'s', async () => {
    db.rows = [row({ reaction_counts: { '👍': 2 } })]
    db.mine = [{ message_id: 'm1', emoji: '👍' }]
    mountChat()
    await chat.load()
    await vi.waitFor(() => expect(chat.reactedWith('m1', '👍')).toBe(true))
    expect(chat.conversation.value).toBe(true)
  })

  it('says it doesn\'t when the rows have no reaction_counts (0209 not applied)', async () => {
    const { reaction_counts: _drop, ...old } = row()
    db.rows = [old]
    mountChat()
    await chat.load()
    expect(chat.conversation.value).toBe(false)
  })

  it('adds a reaction at once, for this room', async () => {
    db.rows = [row()]
    mountChat()
    await chat.load()
    const pending = chat.toggleReaction('m1', '🔥')
    expect(chat.messages.value[0]!.reactionCounts).toEqual({ '🔥': 1 })
    expect(await pending).toEqual({})
    expect(db.inserts).toEqual([{ message_id: 'm1', room_id: 'r1', user_id: 'me', emoji: '🔥' }])
    expect(chat.reactedWith('m1', '🔥')).toBe(true)
  })

  it('takes a reaction back', async () => {
    db.rows = [row({ reaction_counts: { '🔥': 1 } })]
    db.mine = [{ message_id: 'm1', emoji: '🔥' }]
    mountChat()
    await chat.load()
    await vi.waitFor(() => expect(chat.reactedWith('m1', '🔥')).toBe(true))
    await chat.toggleReaction('m1', '🔥')
    expect(db.deletes).toEqual([{ message_id: 'm1', user_id: 'me', emoji: '🔥' }])
    expect(chat.messages.value[0]!.reactionCounts).toEqual({})
  })

  it('rolls back a refused reaction and says why', async () => {
    db.rows = [row()]
    db.writeError = { message: 'reaction_limit' }
    mountChat()
    await chat.load()
    expect(await chat.toggleReaction('m1', '😂')).toEqual({ error: 'reactionLimit' })
    expect(chat.messages.value[0]!.reactionCounts).toEqual({})
    expect(chat.reactedWith('m1', '😂')).toBe(false)
  })

  it('names the parent only when replying', async () => {
    db.rpc.mockResolvedValue({ data: row({ id: 'm2', sender_id: 'me' }), error: null })
    mountChat()
    await chat.send('text', { body: 'plain' })
    expect(db.rpc.mock.calls[0]![1]).not.toHaveProperty('p_reply_to')
    await chat.send('text', { body: 'answer', replyTo: 'm1' })
    expect(db.rpc.mock.calls[1]![1]).toMatchObject({ p_reply_to: 'm1' })
  })

  it('applies an edit, and names a refused one', async () => {
    db.rows = [row({ sender_id: 'me' })]
    mountChat()
    await chat.load()
    db.rpc.mockResolvedValueOnce({ data: row({ sender_id: 'me', body: 'hello!', edited_at: '2026-11-14T10:01:00Z' }), error: null })
    expect(await chat.edit('m1', 'hello!')).toEqual({})
    expect(chat.messages.value[0]!.body).toBe('hello!')
    expect(chat.messages.value[0]!.editedAt).toBe('2026-11-14T10:01:00Z')
    db.rpc.mockResolvedValueOnce({ data: null, error: { message: 'edit_window_passed' } })
    expect(await chat.edit('m1', 'again')).toEqual({ error: 'editWindow' })
  })

  it('finds the message replied to, even when it is older than the loaded window', async () => {
    db.rows = [row({ id: 'm9', reply_to_id: 'old-1' })]
    db.parents = [row({ id: 'old-1', body: 'the original question' })]
    mountChat()
    await chat.load()
    await vi.waitFor(() => expect(chat.parentOf(chat.messages.value[0]!)?.body).toBe('the original question'))
  })
})
