// @vitest-environment node
//
// POST /api/rum end to end against a stand-in for the database: it stores a valid sample,
// refuses an invalid one, never turns a storage failure into an error the (already gone)
// client would see, can be switched off by the operator, and sits behind the shared guard
// middleware's own rate limit and body cap.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { guardScope, MAX_BODY_BYTES, RATE_RULES } from '~~/server/utils/requestGuards'

const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  tables: [] as string[],
  fail: null as 'error' | 'throw' | null,
  clientCalls: 0
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => {
    db.clientCalls += 1
    return {
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          db.tables.push(table)
          if (db.fail === 'throw') throw new Error('socket hang up')
          if (db.fail === 'error') return { error: { code: '42501', message: 'permission denied' } }
          db.rows.push(row)
          return { error: null }
        }
      })
    }
  }
}))

let bodyToReturn: unknown
const g = globalThis as Record<string, unknown>

beforeAll(() => {
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setResponseStatus = vi.fn((event: { status?: number }, code: number) => { event.status = code })
})

type Event = { status?: number; node: { req: { headers: Record<string, string>; socket: { remoteAddress: string } } } }
let handler: (event: Event) => Promise<unknown>

beforeAll(async () => {
  handler = (await import('~~/server/api/rum.post')).default as unknown as typeof handler
})

const sample = {
  v: 1, build: '0.35.1', device: 'phone', cores: '3-4', mem: '4', net: '4g', boot: 'cold',
  bootMs: 7000, steps: { hydrate: 3000, mount: 1500 }, lcp: 3200, cls: 0.02, inp: 220, longTasks: 12, longTaskMs: 900
}

const call = () => {
  const event: Event = { node: { req: { headers: { 'cf-connecting-ip': '203.0.113.9' }, socket: { remoteAddress: '203.0.113.9' } } } }
  return handler(event).then((result) => ({ result, status: event.status }))
}

beforeEach(() => {
  db.rows = []
  db.tables = []
  db.fail = null
  db.clientCalls = 0
  bodyToReturn = sample
  delete process.env.NEXOW_RUM
})

afterEach(() => {
  delete process.env.NEXOW_RUM
})

describe('POST /api/rum', () => {
  it('stores a valid sample in perf_samples and answers 204', async () => {
    const { result, status } = await call()
    expect(status).toBe(204)
    expect(result).toBeNull()
    expect(db.tables).toEqual(['perf_samples'])
    expect(db.rows[0]).toMatchObject({ build: '0.35.1', device: 'phone', boot: 'cold', boot_ms: 7000, hydrate_ms: 3000, lcp_ms: 3200 })
  })

  it('stores nothing identifying, even when the caller has an address and the body tries to add one', async () => {
    bodyToReturn = { ...sample, ip: '203.0.113.9', userId: 'u1', url: 'https://x.nexow.ai/secret' }
    await call()
    expect(JSON.stringify(db.rows[0])).not.toMatch(/203\.0\.113\.9|u1|secret/)
  })

  it('rejects an invalid sample with 400 and stores nothing', async () => {
    bodyToReturn = { ...sample, device: 'smart-fridge' }
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
    expect(db.rows).toHaveLength(0)
  })

  it('rejects a body that is not JSON', async () => {
    bodyToReturn = undefined
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
  })

  it.each(['error', 'throw'] as const)('still answers 204 when storage fails (%s) — telemetry is never an error surface', async (mode) => {
    db.fail = mode
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { status } = await call()
    expect(status).toBe(204)
    // what is logged is the build and an error code/name — never the payload or the address
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/203\.0\.113\.9|hydrate|3200/)
    warn.mockRestore()
  })

  it('can be switched off by the operator: NEXOW_RUM=0 stores nothing and does not even open the database', async () => {
    process.env.NEXOW_RUM = '0'
    const { status } = await call()
    expect(status).toBe(204)
    expect(db.rows).toHaveLength(0)
    expect(db.clientCalls).toBe(0)
  })
})

describe('guard scope', () => {
  it('puts /api/rum behind its own rate limit and a small body cap', () => {
    expect(guardScope('/api/rum')).toBe('rum')
    expect(guardScope('/api/rum?x=1')).toBe('rum')
    expect(RATE_RULES.rum.limit).toBeGreaterThan(0)
    expect(MAX_BODY_BYTES.rum).toBe(2 * 1024)
  })

  it('does not capture other routes', () => {
    expect(guardScope('/api/rumble')).toBeNull()
    expect(guardScope('/api/devices/heartbeat')).toBe('device')
  })
})
