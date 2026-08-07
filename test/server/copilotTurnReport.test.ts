// @vitest-environment node
//
// POST /api/copilot/report — "Report a problem" from Copilot chat
// (server/api/copilot/report.post.ts, see supabase/migrations/0130).

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

interface ReportRow {
  id: string
  reporter_id: string
  conversation_id: string
  message_id: string
  message: string
  include_debug: boolean
  debug_payload: unknown
}

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
const db = vi.hoisted(() => ({
  rows: [] as ReportRow[],
  seq: 0,
  insertError: false
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table !== 'copilot_turn_reports') throw new Error(`unexpected table ${table}`)
      return {
        insert: (row: Omit<ReportRow, 'id'>) => ({
          select: () => ({
            single: async () => {
              if (db.insertError) return { data: null, error: { message: 'insert failed' } }
              const saved = { id: `report-${++db.seq}`, ...row }
              db.rows.push(saved)
              return { data: { id: saved.id }, error: null }
            }
          })
        })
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
let report: Handler

beforeAll(async () => {
  report = (await import('~~/server/api/copilot/report.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  db.rows = []
  db.seq = 0
  db.insertError = false
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

const BASE = { conversationId: 'c1', messageId: 'm1', message: 'The answer was nonsense.' }

describe('POST /api/copilot/report', () => {
  it('refuses a signed-out caller before touching the table', async () => {
    authState.user = null
    bodyToReturn = BASE
    await expect(report(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a missing conversationId, messageId, or message', async () => {
    bodyToReturn = { messageId: 'm1', message: 'x' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { conversationId: 'c1', message: 'x' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { conversationId: 'c1', messageId: 'm1', message: '   ' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })

    expect(db.rows).toHaveLength(0)
  })

  it('stores a plain report with no debug payload', async () => {
    bodyToReturn = BASE
    const res = await report(event())

    expect(res).toEqual({ ok: true, id: 'report-1' })
    expect(db.rows).toEqual([
      {
        id: 'report-1',
        reporter_id: 'user-1',
        conversation_id: 'c1',
        message_id: 'm1',
        message: 'The answer was nonsense.',
        include_debug: false,
        debug_payload: null
      }
    ])
  })

  it('scopes the report to the session, not to anything the body claims', async () => {
    authState.user = { sub: 'user-7' }
    bodyToReturn = { ...BASE, reporterId: 'someone-else' }
    await report(event())
    expect(db.rows[0]!.reporter_id).toBe('user-7')
  })

  it('stores the debug payload when includeDebug is on', async () => {
    bodyToReturn = {
      ...BASE,
      includeDebug: true,
      debug: {
        prompt: 'what moved markets?',
        response: 'Here is a summary.',
        thinking: 'looked at headlines',
        events: '[search done] markets today'
      }
    }
    await report(event())

    expect(db.rows[0]!.include_debug).toBe(true)
    expect(db.rows[0]!.debug_payload).toMatchObject({
      prompt: 'what moved markets?',
      events: '[search done] markets today'
    })
  })

  it('drops the debug payload when includeDebug is false, even if the body still carries one', async () => {
    bodyToReturn = {
      ...BASE,
      includeDebug: false,
      debug: { prompt: 'p', response: 'r', thinking: 't', events: 'e' }
    }
    await report(event())

    expect(db.rows[0]!.include_debug).toBe(false)
    expect(db.rows[0]!.debug_payload).toBeNull()
  })

  it('rejects an oversized field with 413 before writing anything', async () => {
    bodyToReturn = { ...BASE, message: 'x'.repeat(5000) }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 413 })
    expect(db.rows).toHaveLength(0)
  })

  it('surfaces a storage failure as 500', async () => {
    db.insertError = true
    bodyToReturn = BASE
    await expect(report(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
