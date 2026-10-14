// @vitest-environment node
//
// POST /api/rum end to end against a stand-in for the database: it stores a valid sample,
// refuses an invalid one, never turns a storage failure into an error the (already gone)
// client would see, can be switched off by the operator, and sits behind the shared guard
// middleware's own rate limit and body cap.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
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

vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readBody: vi.fn(async () => bodyToReturn)
}))

// `setResponseStatus` is also a Nuxt app composable; under Vitest the real one takes its
// client branch and the 204 never lands on the response. Point that import back at h3 (the same
// fix test/server/contactAndHealth.test.ts documents) so the status asserted is the real one.
vi.mock('#app/composables/ssr', async () => ({
  setResponseStatus: (await vi.importActual<typeof import('h3')>('h3')).setResponseStatus
}))

let lastRes: ServerResponse
let handler: (event: H3Event) => Promise<unknown>

beforeAll(async () => {
  const h3 = await import('h3')
  const g = globalThis as Record<string, unknown>
  for (const name of ['defineEventHandler', 'createError', 'readBody', 'setResponseStatus']) {
    g[name] = (h3 as unknown as Record<string, unknown>)[name]
  }
  handler = (await import('~~/server/api/rum.post')).default as unknown as typeof handler
})

const sample = {
  v: 1, build: '0.35.1', device: 'phone', cores: '3-4', mem: '4', net: '4g', boot: 'cold',
  bootMs: 7000, steps: { hydrate: 3000, mount: 1500 }, lcp: 3200, cls: 0.02, inp: 220, longTasks: 12, longTaskMs: 900
}

/** A real event from a client at 203.0.113.9 — the route must neither read nor store that. */
const call = () => {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/rum'
  req.headers['cf-connecting-ip'] = '203.0.113.9'
  lastRes = new ServerResponse(req)
  return handler(createEvent(req, lastRes)).then((result) => ({ result, status: lastRes.statusCode }))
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

  it('accepts the same sample when it arrives as a string (a text/plain beacon body)', async () => {
    bodyToReturn = JSON.stringify(sample)
    const { status } = await call()
    expect(status).toBe(204)
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0]).toMatchObject({ build: '0.35.1', boot_ms: 7000 })
  })

  it('still rejects a string that is not a JSON sample', async () => {
    bodyToReturn = 'hello'
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = JSON.stringify({ ...sample, device: 'smart-fridge' })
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
