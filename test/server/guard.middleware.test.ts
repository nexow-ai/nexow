// @vitest-environment node
//
// Unit tests for the server-boundary guard middleware
// `server/middleware/0.guard.ts`. Like the route tests, the handler reads Nitro
// auto-imports (defineEventHandler, createError, getRequestIP, getRequestHeader,
// setResponseHeader) off `globalThis` in this bare node env, so we install them
// before importing the module: defineEventHandler/createError come from `h3` for
// authentic H3Error shapes; the request/response helpers are controllable stubs.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

let reqIp = '0.0.0.0'
let reqHeaders: Record<string, string> = {}
const responseHeaders: Record<string, string> = {}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestIP = () => reqIp
  g.getRequestHeader = (_e: unknown, name: string) => reqHeaders[name.toLowerCase()]
  g.setResponseHeader = (_e: unknown, name: string, value: string) => {
    responseHeaders[name.toLowerCase()] = String(value)
  }
})

type Handler = (event: unknown) => unknown
let guard: Handler
beforeAll(async () => {
  const mod = await import('~~/server/middleware/0.guard')
  guard = mod.default as unknown as Handler
})

function event(
  path: string,
  opts: { method?: string; headers?: Record<string, string>; ip?: string } = {}
): unknown {
  reqIp = opts.ip ?? '0.0.0.0'
  reqHeaders = Object.fromEntries(
    Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  )
  return { path, method: opts.method ?? 'POST' }
}

// Run the guard and return the HTTP status it threw (or undefined if it passed).
function statusOf(run: () => unknown): number | undefined {
  try {
    run()
    return undefined
  } catch (e) {
    return (e as { statusCode?: number }).statusCode
  }
}

beforeEach(() => {
  for (const k of Object.keys(responseHeaders)) delete responseHeaders[k]
  delete process.env.NUXT_CODEGEN_SECRET
  delete process.env.NEXOW_CODEGEN_RPM
  delete process.env.NEXOW_CONNECTOR_RPM
})

describe('server guard middleware', () => {
  it('passes unguarded paths through untouched', () => {
    expect(statusOf(() => guard(event('/api/health', { ip: 'u1' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBeUndefined()
  })

  it('allows a codegen request and sets rate-limit headers', () => {
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'ok1' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBe('20')
    expect(Number(responseHeaders['x-ratelimit-remaining'])).toBe(19)
  })

  it('gates codegen behind the shared secret when configured', () => {
    process.env.NUXT_CODEGEN_SECRET = 's3cret'
    // No header → 401.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'sec1' })))).toBe(401)
    // Correct header → allowed.
    expect(
      statusOf(() =>
        guard(event('/api/widgets/generate', { ip: 'sec2', headers: { 'x-nexow-codegen-secret': 's3cret' } }))
      )
    ).toBeUndefined()
    // The connector routes are not gated by the codegen secret.
    expect(statusOf(() => guard(event('/api/connectors/binance', { ip: 'sec3' })))).toBeUndefined()
  })

  it('returns 429 once the per-IP budget is exhausted', () => {
    process.env.NEXOW_CODEGEN_RPM = '2'
    const hit = () => guard(event('/api/widgets/generate', { ip: 'rl1' }))
    expect(statusOf(hit)).toBeUndefined() // 1
    expect(statusOf(hit)).toBeUndefined() // 2
    expect(statusOf(hit)).toBe(429) // 3 — over budget
    expect(responseHeaders['retry-after']).toBeDefined()
  })

  it('rate-limits each IP independently', () => {
    process.env.NEXOW_CODEGEN_RPM = '1'
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iA' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iA' })))).toBe(429)
    // A different IP still has its own budget.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iB' })))).toBeUndefined()
  })

  it('rejects an over-cap codegen body (413) and allows one within the cap', () => {
    const over = String(512 * 1024 + 1)
    expect(
      statusOf(() => guard(event('/api/widgets/generate', { ip: 'sz1', headers: { 'content-length': over } })))
    ).toBe(413)
    expect(
      statusOf(() => guard(event('/api/widgets/generate', { ip: 'sz2', headers: { 'content-length': '2048' } })))
    ).toBeUndefined()
  })

  it('applies the smaller connector body cap', () => {
    const overConnector = String(32 * 1024 + 1) // within codegen cap, over connector cap
    expect(
      statusOf(() =>
        guard(event('/api/connectors/binance', { ip: 'cz1', headers: { 'content-length': overConnector } }))
      )
    ).toBe(413)
  })
})
