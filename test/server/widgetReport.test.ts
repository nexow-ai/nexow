// @vitest-environment node
//
// POST /api/widgets/report — "Report this build" from widget chat
// (server/api/widgets/report.post.ts, see supabase/migrations/0125).
//
// What this protects:
//
//   * Auth-gated: a signed-out caller never reaches the insert.
//   * The reporter_id column is set from the SESSION, never trusted from the body —
//     otherwise one account could file a report attributed to another.
//   * `includeDebug: false` means the debug blob is DROPPED server-side even if the
//     client still sent one — the toggle is a privacy control, not a hint.
//   * Oversized fields (a per-field cap, not just the body-byte cap) are rejected
//     with 413 before anything is written.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

interface ReportRow {
  id: string
  reporter_id: string
  widget_id: string
  message_id: string | null
  turn_id: string | null
  version_id: string | null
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
      if (table !== 'widget_build_reports') throw new Error(`unexpected table ${table}`)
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

// ---- Nitro auto-import shims ---------------------------------------------------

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
  report = (await import('~~/server/api/widgets/report.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  db.rows = []
  db.seq = 0
  db.insertError = false
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined
})

const BASE = { widgetId: 'w1', message: 'The chart never rendered.' }

describe('POST /api/widgets/report', () => {
  it('refuses a signed-out caller before touching the table', async () => {
    authState.user = null
    bodyToReturn = BASE
    await expect(report(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a missing widgetId or message', async () => {
    bodyToReturn = { message: 'no widget id' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { widgetId: 'w1', message: '   ' }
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
        widget_id: 'w1',
        message_id: null,
        turn_id: null,
        version_id: null,
        message: 'The chart never rendered.',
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

  it('carries the turn/version ids and trims the message', async () => {
    bodyToReturn = { ...BASE, message: '  padded  ', messageId: 'm1', turnId: 't1', versionId: 'v1' }
    await report(event())

    expect(db.rows[0]).toMatchObject({
      message: 'padded',
      message_id: 'm1',
      turn_id: 't1',
      version_id: 'v1'
    })
  })

  it('stores the debug payload when includeDebug is on', async () => {
    bodyToReturn = {
      ...BASE,
      includeDebug: true,
      debug: {
        prompt: 'a btc chart',
        code: 'export default { render() {} }',
        response: 'Built it!',
        thinking: 'reasoned about it',
        logs: [{ level: 'error', message: 'TypeError', time: 1 }]
      }
    }
    await report(event())

    expect(db.rows[0]!.include_debug).toBe(true)
    expect(db.rows[0]!.debug_payload).toMatchObject({
      prompt: 'a btc chart',
      code: 'export default { render() {} }'
    })
  })

  // The opt-in flag is a privacy control, not a hint: a false flag must mean the
  // debug blob never lands in the row, even if the client's request still carried one
  // (a stale toggle read, a bug, or a tampered request).
  it('drops the debug payload when includeDebug is false, even if the body still carries one', async () => {
    bodyToReturn = {
      ...BASE,
      includeDebug: false,
      debug: { code: 'export default {}', prompt: 'p', response: 'r', thinking: 't', logs: [] }
    }
    await report(event())

    expect(db.rows[0]!.include_debug).toBe(false)
    expect(db.rows[0]!.debug_payload).toBeNull()
  })

  it('rejects an oversized field with 413 before writing anything', async () => {
    bodyToReturn = { widgetId: 'w1', message: 'x'.repeat(5000) }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 413 })
    expect(db.rows).toHaveLength(0)
  })

  it('surfaces a storage failure as 500', async () => {
    db.insertError = true
    bodyToReturn = BASE
    await expect(report(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
