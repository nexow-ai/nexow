// @vitest-environment node
//
// POST /api/errors end to end against a stand-in for the database, plus the Nitro hook that records
// the server's own 5xx errors. Both store a valid report, never turn a storage failure into an error
// the (already gone) client would see, stay silent while the table is missing (deploys ship before
// migrations), can be switched off by the operator, and the route sits behind the shared guard
// middleware's own rate limit and body cap.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createError, createEvent, defineEventHandler, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { guardScope, MAX_BODY_BYTES, RATE_RULES } from '~~/server/utils/requestGuards'

const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  tables: [] as string[],
  fail: null as 'error' | 'throw' | 'missing' | null,
  clientCalls: 0
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => {
    db.clientCalls += 1
    return {
      from: (table: string) => ({
        insert: async (rows: Record<string, unknown>[]) => {
          db.tables.push(table)
          if (db.fail === 'throw') throw new Error('socket hang up')
          if (db.fail === 'error') return { error: { code: '42501', message: 'permission denied' } }
          if (db.fail === 'missing') return { error: { code: 'PGRST205', message: "Could not find the table 'public.error_events' in the schema cache" } }
          db.rows.push(...rows)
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

// Same fix as rumRoute.test.ts: point Nuxt's `setResponseStatus` composable back at h3's.
vi.mock('#app/composables/ssr', async () => ({
  setResponseStatus: (await vi.importActual<typeof import('h3')>('h3')).setResponseStatus
}))

// The bare `useRuntimeConfig()` auto-import in the Nitro plugin resolves to #app/nuxt under vitest
// (see billingWebhook.test.ts); override only that export, so the plugin reads a build string.
vi.mock('#app/nuxt', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRuntimeConfig: () => ({ public: { appVersion: '0.36.0' } })
}))

type ErrorHook = (error: unknown, context: { event?: unknown }) => Promise<void> | void

let lastRes: ServerResponse
let handler: (event: H3Event) => Promise<unknown>
let errorHook: ErrorHook

beforeAll(async () => {
  const h3 = await import('h3')
  const g = globalThis as Record<string, unknown>
  for (const name of ['defineEventHandler', 'createError', 'readBody', 'setResponseStatus']) {
    g[name] = (h3 as unknown as Record<string, unknown>)[name]
  }
  g.defineNitroPlugin = (fn: unknown) => fn
  g.useRuntimeConfig = () => ({ public: { appVersion: '0.36.0' } })
  handler = (await import('~~/server/api/errors.post')).default as unknown as typeof handler

  const plugin = (await import('~~/server/plugins/errorCapture')).default as unknown as (app: unknown) => void
  plugin({ hooks: { hook: (name: string, fn: ErrorHook) => { if (name === 'error') errorHook = fn } } })
})

const report = {
  v: 1,
  build: '0.36.0',
  device: 'phone',
  events: [
    { kind: 'vue', message: "TypeError: Cannot read properties of undefined (reading 'map')", frames: 'Ab12Cd34.js:1:2345', count: 3 },
    { kind: 'rejection', message: 'Failed for alice@example.com with sk-ant-api03-AbCdEf1234567890', frames: '', count: 1 }
  ]
}

/** A real event from a client at 203.0.113.9 — the route must neither read nor store that. */
const call = () => {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/errors'
  req.headers['cf-connecting-ip'] = '203.0.113.9'
  lastRes = new ServerResponse(req)
  return handler(createEvent(req, lastRes)).then((result) => ({ result, status: lastRes.statusCode }))
}

beforeEach(() => {
  db.rows = []
  db.tables = []
  db.fail = null
  db.clientCalls = 0
  bodyToReturn = report
  delete process.env.NEXOW_ERRORS
})

afterEach(() => {
  delete process.env.NEXOW_ERRORS
})

describe('POST /api/errors', () => {
  it('stores each report as a row in error_events and answers 204', async () => {
    const { result, status } = await call()
    expect(status).toBe(204)
    expect(result).toBeNull()
    expect(db.tables).toEqual(['error_events'])
    expect(db.rows).toHaveLength(2)
    expect(db.rows[0]).toMatchObject({ build: '0.36.0', device: 'phone', kind: 'vue', count: 3, frames: 'Ab12Cd34.js:1:2345' })
    expect(db.rows[0]!.fingerprint).toMatch(/^[0-9a-f]{16}$/)
  })

  it('re-scrubs on the way in and stores nothing identifying, even when the body tries to add it', async () => {
    bodyToReturn = { ...report, ip: '203.0.113.9', userId: 'u1', url: 'https://x.nexow.ai/secret' }
    await call()
    const stored = JSON.stringify(db.rows)
    expect(stored).not.toMatch(/203\.0\.113\.9|"u1"|secret|alice|example\.com|sk-ant|AbCdEf/)
    expect(Object.keys(db.rows[0]!).sort()).toEqual(['build', 'count', 'device', 'fingerprint', 'frames', 'kind', 'message'])
  })

  it('rejects an invalid report with 400 and stores nothing', async () => {
    bodyToReturn = { ...report, device: 'smart-fridge' }
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { ...report, events: [{ ...report.events[0], kind: 'server' }] }
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
    expect(db.rows).toHaveLength(0)
  })

  it('accepts the same report when it arrives as a string (a text/plain beacon body)', async () => {
    bodyToReturn = JSON.stringify(report)
    const { status } = await call()
    expect(status).toBe(204)
    expect(db.rows).toHaveLength(2)
  })

  it('rejects a body that is not JSON', async () => {
    bodyToReturn = 'hello'
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = undefined
    await expect(call()).rejects.toMatchObject({ statusCode: 400 })
  })

  it.each(['error', 'throw'] as const)('still answers 204 when storage fails (%s), logging only the build and a code', async (mode) => {
    db.fail = mode
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { status } = await call()
    expect(status).toBe(204)
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/203\.0\.113\.9|Cannot read|Ab12Cd34|<email>/)
    warn.mockRestore()
  })

  it('stays silent while the table is missing (PGRST205): deploys ship before migrations', async () => {
    db.fail = 'missing'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { status } = await call()
    expect(status).toBe(204)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('can be switched off by the operator: NEXOW_ERRORS=0 stores nothing and does not even open the database', async () => {
    process.env.NEXOW_ERRORS = '0'
    const { status } = await call()
    expect(status).toBe(204)
    expect(db.rows).toHaveLength(0)
    expect(db.clientCalls).toBe(0)
  })
})

describe('guard scope', () => {
  it('puts /api/errors behind its own rate limit and an 8 KB body cap', () => {
    expect(guardScope('/api/errors')).toBe('errors')
    expect(guardScope('/api/errors?x=1')).toBe('errors')
    expect(RATE_RULES.errors).toEqual({ limit: 30, windowMs: 60_000 })
    expect(MAX_BODY_BYTES.errors).toBe(8 * 1024)
  })

  it('does not capture other routes', () => {
    expect(guardScope('/api/errorsx')).toBeNull()
    expect(guardScope('/api/rum')).toBe('rum')
  })

  describe('the middleware', () => {
    let reqHeaders: Record<string, string> = {}
    let reqIp = '0.0.0.0'
    let guard: (event: unknown) => unknown

    beforeAll(async () => {
      const g = globalThis as Record<string, unknown>
      g.defineEventHandler = defineEventHandler
      g.createError = createError
      g.getRequestIP = () => reqIp
      g.getRequestHeader = (_e: unknown, name: string) => reqHeaders[name.toLowerCase()]
      g.setResponseHeader = () => {}
      guard = (await import('~~/server/middleware/0.guard')).default as unknown as typeof guard
    })
    beforeEach(() => { delete process.env.NEXOW_ERRORS_RPM })

    const statusOf = (ip: string, length: string | undefined) => {
      reqIp = ip
      reqHeaders = length === undefined ? {} : { 'content-length': length }
      try { guard({ path: '/api/errors', method: 'POST' }); return undefined } catch (e) { return (e as { statusCode?: number }).statusCode }
    }

    it('lets a normal report through and refuses one over 8 KB (413) or with no length (411)', () => {
      expect(statusOf('err-ok', '3000')).toBeUndefined()
      expect(statusOf('err-edge', '8192')).toBeUndefined()
      expect(statusOf('err-big', '8193')).toBe(413)
      expect(statusOf('err-nolen', undefined)).toBe(411)
    })

    it('429s after 30 reports a minute from one address, and not another address', () => {
      for (let i = 0; i < 30; i++) expect(statusOf('err-flood', '500')).toBeUndefined()
      expect(statusOf('err-flood', '500')).toBe(429)
      expect(statusOf('err-other', '500')).toBeUndefined()
    })
  })
})

describe('the server error hook (server/plugins/errorCapture.ts)', () => {
  const requestEvent = (path = '/api/widgets/apps/3f2a9c1e-0000-4000-8000-000000000000/call?token=abc') =>
    ({ method: 'POST', path, context: {}, node: { req: { headers: { 'cf-connecting-ip': '203.0.113.9' } } } })

  const fault = (message: string, statusCode?: number) => {
    const err = new Error(message) as Error & { statusCode?: number }
    if (statusCode) err.statusCode = statusCode
    err.stack = `Error: ${message}\n    at run (index.js:10:20)`
    return err
  }

  it('records an unexpected 5xx as a `server` row with the route shape, never ids, query or address', async () => {
    await errorHook(fault('boom for carol@example.com'), { event: requestEvent() })
    expect(db.tables).toEqual(['error_events'])
    expect(db.rows[0]).toMatchObject({ kind: 'server', device: null, build: '0.36.0', count: 1, frames: 'index.js:10:20' })
    expect(db.rows[0]!.message).toBe('500 POST /api/widgets/apps/:id/call: boom for <email>')
    expect(JSON.stringify(db.rows)).not.toMatch(/203\.0\.113\.9|carol|token|3f2a9c1e/)
  })

  it('ignores 4xx errors (createError with a status under 500)', async () => {
    await errorHook(fault('Invalid error report', 400), { event: requestEvent('/api/errors') })
    await errorHook(fault('Too many requests', 429), { event: requestEvent('/api/rum') })
    expect(db.clientCalls).toBe(0)
  })

  it('records the same fault once per minute per isolate', async () => {
    await errorHook(fault('upstream down', 502), { event: requestEvent('/api/connections/kraken') })
    await errorHook(fault('upstream down', 502), { event: requestEvent('/api/connections/kraken') })
    expect(db.rows).toHaveLength(1)
  })

  it('skips errors with no request behind them', async () => {
    await errorHook(fault('plugin failed at startup'), {})
    expect(db.clientCalls).toBe(0)
  })

  it('honours NEXOW_ERRORS=0', async () => {
    process.env.NEXOW_ERRORS = '0'
    await errorHook(fault('switched off'), { event: requestEvent('/api/off') })
    expect(db.clientCalls).toBe(0)
  })

  it('swallows a missing table quietly and a storage failure without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    db.fail = 'missing'
    await expect(errorHook(fault('first fault'), { event: requestEvent('/api/a') })).resolves.toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    db.fail = 'throw'
    await expect(errorHook(fault('second fault'), { event: requestEvent('/api/b') })).resolves.toBeUndefined()
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/second fault|203\.0\.113\.9/)
    warn.mockRestore()
  })

  it('never throws, whatever it is handed', () => {
    expect(() => errorHook(null, { event: requestEvent() })).not.toThrow()
    expect(() => errorHook({ statusCode: 'weird' }, { event: { context: null } })).not.toThrow()
  })
})
