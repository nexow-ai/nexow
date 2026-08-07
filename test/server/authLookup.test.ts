// @vitest-environment node
//
// The three unauthenticated lookup routes the sign-in flow leans on before a session
// exists — `server/api/auth/{exists,username,confirmed}.post.ts`.
//
// Each one exists because the browser CANNOT ask these questions directly: Supabase
// deliberately has no public email-existence endpoint, and `profiles` grants SELECT
// only to `authenticated`. So each route reaches a narrow SECURITY DEFINER function
// through the service-role client — a key that must never reach the browser, which is
// exactly why these routes are the only callers.
//
// That makes them the app's enumeration surface, and what these tests protect is the
// discipline that keeps them narrow:
//
//   * only the RPC's own answer is returned — never a row, never a DB error;
//   * a malformed handle is answered WITHOUT a database round trip at all, so the
//     cheapest enumeration attempt is also the one that never reaches the DB;
//   * emails are normalised (trimmed, lower-cased) before lookup, so `A@B.com ` and
//     `a@b.com` cannot be probed as two different accounts;
//   * an RPC failure is a 500 with a generic message — the underlying error is logged
//     server-side, not handed to an anonymous caller.
//
// The per-IP rate limit and body cap that blunt bulk enumeration are middleware
// (scope 'auth'), covered in test/server/guard.middleware.test.ts.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const rpc = vi.hoisted(() => ({
  fn: vi.fn(async (..._args: any[]) => ({ data: null, error: null }) as any),
  calls: [] as { name: string, args: Record<string, unknown> }[]
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: () => ({
    rpc: (name: string, args: Record<string, unknown>) => {
      rpc.calls.push({ name, args })
      return rpc.fn(name, args)
    }
  })
}))

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let exists: Handler
let username: Handler
let confirmed: Handler

beforeAll(async () => {
  exists = (await import('~~/server/api/auth/exists.post')).default as unknown as Handler
  username = (await import('~~/server/api/auth/username.post')).default as unknown as Handler
  confirmed = (await import('~~/server/api/auth/confirmed.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

beforeEach(() => {
  rpc.calls = []
  rpc.fn.mockReset()
  rpc.fn.mockResolvedValue({ data: null, error: null })
  bodyToReturn = undefined
})

describe('POST /api/auth/exists', () => {
  it('returns only the narrow { exists, providers } shape the RPC answers with', async () => {
    rpc.fn.mockResolvedValue({ data: [{ exists: true, providers: ['google', 'email'] }], error: null })
    bodyToReturn = { email: 'ada@example.com' }

    const res = await exists(event())
    expect(res).toEqual({ exists: true, providers: ['google', 'email'] })
    expect(rpc.calls[0]!.name).toBe('email_lookup')
  })

  it('accepts the RPC answering with a bare row instead of a set', async () => {
    rpc.fn.mockResolvedValue({ data: { exists: true, providers: ['email'] }, error: null })
    bodyToReturn = { email: 'ada@example.com' }
    expect(await exists(event())).toEqual({ exists: true, providers: ['email'] })
  })

  it('normalises to a stable shape when the row is empty or providers are absent', async () => {
    for (const data of [null, [], [{}], [{ exists: false }], [{ exists: true, providers: 'not-an-array' }]]) {
      rpc.fn.mockResolvedValue({ data, error: null })
      bodyToReturn = { email: 'ada@example.com' }
      const res = await exists(event())
      expect(Array.isArray(res.providers), JSON.stringify(data)).toBe(true)
      expect(typeof res.exists, JSON.stringify(data)).toBe('boolean')
    }
  })

  it('trims and lower-cases before lookup, so one account cannot be probed as several', async () => {
    rpc.fn.mockResolvedValue({ data: [{ exists: true, providers: [] }], error: null })
    bodyToReturn = { email: '  Ada@Example.COM  ' }
    await exists(event())
    expect(rpc.calls[0]!.args).toEqual({ p_email: 'ada@example.com' })
  })

  it('rejects junk without spending a database call', async () => {
    for (const email of [undefined, '', '   ', 'not-an-email', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@e.com`]) {
      bodyToReturn = { email }
      await expect(exists(event()), String(email)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rpc.calls).toHaveLength(0)
  })

  it('answers a generic 500 on RPC failure, without echoing the database error', async () => {
    rpc.fn.mockResolvedValue({ data: null, error: { message: 'permission denied for relation users' } })
    bodyToReturn = { email: 'ada@example.com' }
    await expect(exists(event())).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Lookup failed' })
  })
})

describe('POST /api/auth/username', () => {
  it('reports a free handle as available', async () => {
    rpc.fn.mockResolvedValue({ data: true, error: null })
    bodyToReturn = { username: 'ada_lovelace' }
    expect(await username(event())).toEqual({ available: true, valid: true })
    expect(rpc.calls[0]!).toEqual({ name: 'username_available', args: { p_username: 'ada_lovelace' } })
  })

  it('reports a taken handle as unavailable but still valid', async () => {
    rpc.fn.mockResolvedValue({ data: false, error: null })
    bodyToReturn = { username: 'taken' }
    expect(await username(event())).toEqual({ available: false, valid: true })
  })

  it('answers a malformed handle WITHOUT any database round trip', async () => {
    // Too short, too long, uppercase, punctuation, spaces, SQL-ish — a malformed
    // handle can never be available, so it is refused before it can cost a query.
    // NB: 'Ada' is deliberately absent — the route lower-cases before validating,
    // so it is a WELL-FORMED handle (see the normalisation test below), not a
    // malformed one.
    for (const handle of [undefined, '', 'ab', 'x'.repeat(25), 'ada-lovelace', 'ada lovelace', "a'; drop--", 'ada.lovelace']) {
      bodyToReturn = { username: handle }
      expect(await username(event()), String(handle)).toEqual({ available: false, valid: false })
    }
    expect(rpc.calls).toHaveLength(0)
  })

  it('lower-cases and trims a handle that is otherwise well formed', async () => {
    rpc.fn.mockResolvedValue({ data: true, error: null })
    bodyToReturn = { username: '  ADA_99  ' }
    expect(await username(event())).toEqual({ available: true, valid: true })
    expect(rpc.calls[0]!.args).toEqual({ p_username: 'ada_99' })
  })

  it('answers a generic 500 on RPC failure', async () => {
    rpc.fn.mockResolvedValue({ data: null, error: { message: 'function does not exist' } })
    bodyToReturn = { username: 'ada_99' }
    await expect(username(event())).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Lookup failed' })
  })
})

describe('POST /api/auth/confirmed', () => {
  it('reports the confirmation flag as a plain boolean', async () => {
    rpc.fn.mockResolvedValue({ data: true, error: null })
    bodyToReturn = { email: 'ada@example.com' }
    expect(await confirmed(event())).toEqual({ confirmed: true })
    expect(rpc.calls[0]!).toEqual({ name: 'email_confirmed', args: { p_email: 'ada@example.com' } })
  })

  it('coerces a null/absent answer to false rather than leaking undefined', async () => {
    for (const data of [null, undefined, 0, '']) {
      rpc.fn.mockResolvedValue({ data, error: null })
      bodyToReturn = { email: 'ada@example.com' }
      expect(await confirmed(event()), String(data)).toEqual({ confirmed: false })
    }
  })

  it('rejects junk without spending a database call', async () => {
    for (const email of [undefined, '', 'nope', `${'x'.repeat(250)}@e.com`]) {
      bodyToReturn = { email }
      await expect(confirmed(event()), String(email)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rpc.calls).toHaveLength(0)
  })

  it('answers a generic 500 on RPC failure', async () => {
    rpc.fn.mockResolvedValue({ data: null, error: { message: 'boom' } })
    bodyToReturn = { email: 'ada@example.com' }
    await expect(confirmed(event())).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Lookup failed' })
  })
})
