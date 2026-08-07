// @vitest-environment node
//
// POST /api/widgets/like — "Went well" build feedback from widget chat
// (server/api/widgets/like.post.ts, see supabase/migrations/0126).
//
// What this protects:
//
//   * Auth-gated: a signed-out caller never reaches the insert.
//   * The liker_id column is set from the SESSION, never trusted from the body —
//     otherwise one account could like a build attributed to another.
//   * A repeat like for the same version (unique_violation, 23505) is an
//     idempotent success, not an error — the client's "already liked" state is
//     session-only, so a reload must not turn a repeat click into a failure.
//   * Oversized fields (a per-field cap, not just the body-byte cap) are rejected
//     with 413 before anything is written.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

interface LikeRow {
  id: string
  liker_id: string
  widget_id: string
  message_id: string | null
  turn_id: string | null
  version_id: string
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
      if (table !== 'widget_build_likes') throw new Error(`unexpected table ${table}`)
      return {
        insert: async (row: Omit<LikeRow, 'id'>) => {
          if (db.insertError) return { error: db.insertError }
          const dup = db.rows.some((r) => r.liker_id === row.liker_id && r.version_id === row.version_id)
          if (dup) return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
          db.rows.push({ id: `like-${++db.seq}`, ...row })
          return { error: null }
        }
      }
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------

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
  like = (await import('~~/server/api/widgets/like.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  db.rows = []
  db.seq = 0
  db.insertError = null
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

const BASE = { widgetId: 'w1', versionId: 'v1' }

describe('POST /api/widgets/like', () => {
  it('refuses a signed-out caller before touching the table', async () => {
    authState.user = null
    bodyToReturn = BASE
    await expect(like(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a missing widgetId or versionId', async () => {
    bodyToReturn = { versionId: 'v1' }
    await expect(like(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { widgetId: 'w1' }
    await expect(like(event())).rejects.toMatchObject({ statusCode: 400 })

    expect(db.rows).toHaveLength(0)
  })

  it('stores a like scoped to the session, not to anything the body claims', async () => {
    authState.user = { sub: 'user-7' }
    bodyToReturn = { ...BASE, likerId: 'someone-else' }
    const res = await like(event())

    expect(res).toEqual({ ok: true })
    expect(db.rows).toEqual([
      { id: 'like-1', liker_id: 'user-7', widget_id: 'w1', message_id: null, turn_id: null, version_id: 'v1' }
    ])
  })

  it('carries the message/turn ids when present', async () => {
    bodyToReturn = { ...BASE, messageId: 'm1', turnId: 't1' }
    await like(event())

    expect(db.rows[0]).toMatchObject({ message_id: 'm1', turn_id: 't1' })
  })

  it('treats a repeat like for the same version as an idempotent success', async () => {
    bodyToReturn = BASE
    await like(event())
    const res = await like(event())

    expect(res).toEqual({ ok: true })
    expect(db.rows).toHaveLength(1)
  })

  it('rejects an oversized field with 413 before writing anything', async () => {
    bodyToReturn = { widgetId: 'w1', versionId: 'x'.repeat(200) }
    await expect(like(event())).rejects.toMatchObject({ statusCode: 413 })
    expect(db.rows).toHaveLength(0)
  })

  it('surfaces a storage failure as 500', async () => {
    db.insertError = { code: '500', message: 'insert failed' }
    bodyToReturn = BASE
    await expect(like(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
