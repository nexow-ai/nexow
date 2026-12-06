// @vitest-environment node
//
// The sign-in gate on every connection proxy and web-embed route (4.connectionAuth), and the
// internal-call token that lets the server's own adapter calls through it. What it protects:
//   • an anonymous caller cannot use any proxy as a relay, whatever path spelling it tries;
//   • a signed-in caller, and an in-process call carrying this isolate's token, pass;
//   • widget media (<img>/<video> src from the sandbox, no cookie) stays reachable;
//   • the token is only ever attached to in-process paths, never to a URL that leaves.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createError, createEvent, type H3Event } from 'h3'

const auth = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }))
vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => auth.user),
  serverSupabaseClient: vi.fn()
}))

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

function makeEvent(path: string, headers: Record<string, string> = {}): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = path
  req.headers.host = 'x.nexow.ai'
  for (const [k, v] of Object.entries(headers)) req.headers[k.toLowerCase()] = v
  return createEvent(req, new ServerResponse(req))
}

type Middleware = (event: H3Event) => Promise<unknown>
let middleware: Middleware
let needsConnectionAuth: (path: string) => boolean
let internal: typeof import('~~/server/utils/internalCall')

beforeAll(async () => {
  const mod = await import('~~/server/middleware/4.connectionAuth')
  middleware = (mod.default as unknown as { handler?: Middleware }).handler ?? (mod.default as unknown as Middleware)
  needsConnectionAuth = mod.needsConnectionAuth
  internal = await import('~~/server/utils/internalCall')
})

beforeEach(() => {
  auth.user = null
})

describe('needsConnectionAuth', () => {
  it.each([
    '/api/connections/http', '/api/connections/postgres', '/api/connections/iqfeed/stream',
    '/api/embeds/web/check', '/api/embeds/web/server',
    '/api//connections/http', '/api/connections//postgres/', '/API/Connections/http', '/api/connections/%70ostgres',
    '/api/connections/%E0%A4%A'
  ])('gates %j', (path) => {
    expect(needsConnectionAuth(path)).toBe(true)
  })

  it.each(['/api/connections/image', '/api/connections/video/', '/api/connections/video-relay', '/api/health', '/api/copilot/run', '/'])(
    'leaves %j alone',
    (path) => {
      expect(needsConnectionAuth(path)).toBe(false)
    }
  )
})

describe('connection gate', () => {
  it('refuses an anonymous caller', async () => {
    await expect(middleware(makeEvent('/api/connections/postgres'))).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Sign in to use connections' })
  })

  it('lets a signed-in caller through', async () => {
    auth.user = { sub: 'user-1' }
    await expect(middleware(makeEvent('/api/connections/postgres'))).resolves.toBeUndefined()
  })

  it('lets an in-process call with this isolate token through', async () => {
    const event = makeEvent('/api/connections/kucoin', { [internal.INTERNAL_CALL_HEADER]: internal.internalCallToken() })
    await expect(middleware(event)).resolves.toBeUndefined()
  })

  it('refuses a forged or empty internal token', async () => {
    for (const forged of ['x', internal.internalCallToken().replace(/.$/, '0'), crypto.randomUUID()]) {
      const event = makeEvent('/api/connections/http', { [internal.INTERNAL_CALL_HEADER]: forged })
      await expect(middleware(event), forged).rejects.toMatchObject({ statusCode: 401 })
    }
  })

  it('serves widget media anonymously', async () => {
    await expect(middleware(makeEvent('/api/connections/image?u=https%3A%2F%2Fx.dev%2Fa.png'))).resolves.toBeUndefined()
  })
})

describe('isInProcessPath', () => {
  it.each([['/api/connections/kucoin', true], ['/x', true], ['//evil.com/x', false], ['/\\evil.com', false], ['https://evil.com', false], ['api/x', false]])(
    '%j → %s',
    (path, expected) => {
      expect(internal.isInProcessPath(path as string)).toBe(expected)
    }
  )
})

describe('internalFetchLength plugin', () => {
  it('attaches the token to in-process paths only', async () => {
    const seen: Array<{ request: string, headers: Headers }> = []
    const base = {
      create: (opts: { onRequest: (ctx: { request: unknown, options: Record<string, unknown> }) => void }) => {
        return (request: string, options: Record<string, unknown> = {}) => {
          opts.onRequest({ request, options })
          seen.push({ request, headers: new Headers(options.headers as HeadersInit | undefined) })
        }
      }
    }
    const g = globalThis as Record<string, unknown>
    const previous = g.$fetch
    g.$fetch = base
    g.defineNitroPlugin = (fn: () => void) => fn
    try {
      const plugin = (await import('~~/server/plugins/internalFetchLength')).default as unknown as () => void
      plugin()
      const patched = g.$fetch as (r: string, o?: Record<string, unknown>) => void
      patched('/api/connections/kucoin', { method: 'POST', body: { a: 1 } })
      patched('/api/connections/stream')
      patched('https://api.kucoin.com/x')
      patched('//evil.com/x')
    } finally {
      g.$fetch = previous
    }
    const token = (r: string) => seen.find((s) => s.request === r)!.headers.get(internal.INTERNAL_CALL_HEADER)
    expect(token('/api/connections/kucoin')).toBe(internal.internalCallToken())
    expect(token('/api/connections/stream')).toBe(internal.internalCallToken())
    expect(token('https://api.kucoin.com/x')).toBeNull()
    expect(token('//evil.com/x')).toBeNull()
    expect(seen[0]!.headers.get('content-length')).toBe('7')
  })
})
