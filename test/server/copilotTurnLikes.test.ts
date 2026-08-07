// @vitest-environment node
//
// POST /api/copilot/like — "Went well" feedback from Copilot chat
// (server/api/copilot/like.post.ts, see supabase/migrations/0130).

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

interface LikeRow {
  id: string
  liker_id: string
  conversation_id: string
  message_id: string
}

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
const db = vi.hoisted(() => ({
  rows: [] as LikeRow[],
  seq: 0,
  insertError: null as { code: string; message: string } | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table !== 'copilot_turn_likes') throw new Error(`unexpected table ${table}`)
      return {
        insert: async (row: Omit<LikeRow, 'id'>) => {
          if (db.insertError) return { error: db.insertError }
          const dup = db.rows.some((r) => r.liker_id === row.liker_id && r.message_id === row.message_id)
          if (dup) return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
          db.rows.push({ id: `like-${++db.seq}`, ...row })
          return { error: null }
        }
      }
    }
  })
}))

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<any>
let like: Handler

beforeAll(async () => {
  like = (await import('~~/server/api/copilot/like.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  db.rows = []
  db.seq = 0
  db.insertError = null
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

const BASE = { conversationId: 'c1', messageId: 'm1' }

describe('POST /api/copilot/like', () => {
  it('refuses a signed-out caller before touching the table', async () => {
    authState.user = null
    bodyToReturn = BASE
    await expect(like(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a missing conversationId or messageId', async () => {
    bodyToReturn = { messageId: 'm1' }
    await expect(like(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { conversationId: 'c1' }
    await expect(like(event())).rejects.toMatchObject({ statusCode: 400 })

    expect(db.rows).toHaveLength(0)
  })

  it('stores a like scoped to the session, not to anything the body claims', async () => {
    authState.user = { sub: 'user-7' }
    bodyToReturn = { ...BASE, likerId: 'someone-else' }
    const res = await like(event())

    expect(res).toEqual({ ok: true })
    expect(db.rows).toEqual([
      { id: 'like-1', liker_id: 'user-7', conversation_id: 'c1', message_id: 'm1' }
    ])
  })

  it('treats a repeat like for the same message as an idempotent success', async () => {
    bodyToReturn = BASE
    await like(event())
    const res = await like(event())
    expect(res).toEqual({ ok: true })
    expect(db.rows).toHaveLength(1)
  })

  it('surfaces a non-duplicate storage failure as 500', async () => {
    db.insertError = { code: '42P01', message: 'relation missing' }
    bodyToReturn = BASE
    await expect(like(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
