// @vitest-environment node
//
// POST /api/widgets/activity/report: the browser reports its own widgets' data calls. Only the
// caller's own rows, never credits, everything clipped; a signed-out caller is refused.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const state = vi.hoisted(() => ({ userId: null as string | null, body: null as unknown, rows: [] as unknown[] }))

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: vi.fn(async () => state.userId) }))
vi.mock('~~/server/utils/widgetActivity', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('~~/server/utils/widgetActivity')
  return { ...actual, logWidgetActivity: vi.fn((rows: unknown[]) => { state.rows.push(...rows) }) }
})

const USER = '11111111-1111-4111-8111-111111111111'
type Handler = (event: unknown) => Promise<unknown>
let handler: Handler
let networkActivityFor: (userId: string, e: Record<string, unknown>, now?: number) => Record<string, unknown> | null

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => state.body
  const mod = await import('~~/server/api/widgets/activity/report.post')
  handler = mod.default as unknown as Handler
  networkActivityFor = mod.networkActivityFor as unknown as typeof networkActivityFor
})

beforeEach(() => {
  state.userId = USER
  state.body = null
  state.rows = []
})

describe('POST /api/widgets/activity/report', () => {
  it('refuses a caller with no session', async () => {
    state.userId = null
    await expect(handler({})).rejects.toMatchObject({ statusCode: 401 })
  })

  it('files each call under the caller and the widget it names, never with credits', async () => {
    const now = Date.now()
    state.body = {
      events: [
        { widgetId: 'w1', kind: 'data', venue: 'binance', method: 'candles', ok: true, latMs: 84.4, inBytes: 2048, outBytes: 64, at: now - 1000, credits: 999 },
        { widgetId: 'w1', kind: 'http', venue: 'api.example.com', method: 'http', ok: false, latMs: 12, error: 'HTTP 502', at: now },
        { widgetId: 'w1', kind: 'stream', venue: 'binance', ok: true, inBytes: 9000, count: 15, failed: 2, at: now },
        { widgetId: '', kind: 'data' }, // no widget: dropped
        { widgetId: 'w1', kind: 'exec' } // unknown kind: dropped
      ]
    }
    const res = await handler({})
    expect(res).toEqual({ ok: true, accepted: 3 })
    expect(state.rows).toHaveLength(3)
    expect(state.rows[0]).toMatchObject({ userId: USER, widgetId: 'w1', category: 'network', kind: 'data', name: 'binance', status: 'ok', durationMs: 84, details: { method: 'candles', inBytes: 2048, outBytes: 64 } })
    expect((state.rows[0] as Record<string, unknown>).credits).toBeUndefined()
    expect(state.rows[1]).toMatchObject({ kind: 'http', status: 'error', summary: 'HTTP 502' })
    expect(state.rows[2]).toMatchObject({ kind: 'stream', status: 'ok', count: 15, errorCount: 2, details: { ticks: 15, failed: 2 } })
  })

  it('takes at most 200 events per call', async () => {
    state.body = { events: Array.from({ length: 250 }, () => ({ widgetId: 'w1', kind: 'data', venue: 'x', ok: true })) }
    expect(await handler({})).toEqual({ ok: true, accepted: 200 })
  })

  it('keeps a reported time within the last day and clips text', () => {
    const now = 1_700_000_000_000
    const row = networkActivityFor(USER, { widgetId: 'w1', kind: 'data', venue: 'v'.repeat(500), error: 'e'.repeat(500), at: now + 10 * 86_400_000 }, now)!
    expect(row.at).toBe(now)
    expect((row.name as string).length).toBe(80)
    expect((row.summary as string).length).toBe(200)
    expect(networkActivityFor(USER, { widgetId: 'w1', kind: 'data', at: 0 }, now)!.at).toBe(now - 86_400_000)
  })

  it('marks a stream whose every tick failed as an error', () => {
    expect(networkActivityFor(USER, { widgetId: 'w1', kind: 'stream', count: 3, failed: 3 })).toMatchObject({ status: 'error', errorCount: 3 })
  })
})
