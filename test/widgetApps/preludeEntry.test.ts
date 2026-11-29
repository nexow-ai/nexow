// @vitest-environment node
//
// The Worker entry (server/widgetApps/prelude/index.mjs) in isolation: the backend
// module is injected through `createHandler({ loadBackend })`, and `env.NEXOW.fetch`
// is a capture so the test can see the Request the prelude builds for Nitro. What is
// pinned here is the ENVELOPE — the one shape every engine, route and sweep parses.

import { describe, it, expect } from 'vitest'
import { createHandler, KINDS } from '~~/server/widgetApps/prelude/index.mjs'

const MANIFEST = {
  slug: 'hello',
  name: 'Hello',
  permissions: { egress: [], notify: true },
  secrets: ['TOKEN']
}

function backend() {
  return {
    api: {
      plain: async (req: any, ctx: any) => ({ echo: req.query.q ?? null, caller: ctx.auth, method: req.method, route: req.route, body: req.body }),
      status: async () => ({ status: 201, body: { created: true } }),
      record: async () => ({ status: 'active', count: 2 }),
      secret: async (_req: any, ctx: any) => ctx.secrets.get('TOKEN'),
      undefinedResult: async () => undefined
    },
    jobs: {
      poll: async (ctx: any) => {
        ctx.log('polling')
        const row = await ctx.db.insert('prices', { p: 1 })
        await ctx.notify({ title: 'done' })
        return { inserted: row.id, app: ctx.app.id }
      },
      stuck: () => new Promise(() => {}),
      boom: async () => { throw new Error('kaboom') }
    },
    events: {
      'member.joined': async (evt: any, ctx: any) => ({ got: evt, name: ctx.app.name })
    },
    tools: {
      lookup: async (input: any) => ({ symbol: String(input.symbol).toUpperCase() })
    },
    notAFunctionGroup: 'ignored'
  }
}

interface NexowCall { url: string; method: string; token: string | null; body: any }

function fakeEnv(calls: NexowCall[], reply: unknown = { ok: true, result: { id: 'r-1' } }) {
  return {
    WA_MANIFEST: JSON.stringify(MANIFEST),
    WA_DEPLOYMENT_ID: 'dep-7',
    TOKEN: 's3cret',
    NEXOW: {
      fetch: async (req: Request) => {
        calls.push({ url: req.url, method: req.method, token: req.headers.get('x-wa-token'), body: JSON.parse(await req.text()) })
        return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
      }
    }
  }
}

function invocation(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  return new Request('https://w.internal' + path, {
    method: 'POST',
    headers: { 'x-wa-token': 'tok.sig', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  })
}

async function run(path: string, body?: unknown, headers?: Record<string, string>, opts: { backend?: unknown; reply?: unknown } = {}) {
  const calls: NexowCall[] = []
  const handler = createHandler({ loadBackend: async () => ('backend' in opts ? opts.backend : backend()) })
  const res = await handler(invocation(path, body, headers), fakeEnv(calls, opts.reply))
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('application/json')
  return { envelope: await res.json(), calls }
}

describe('prelude entry: describe', () => {
  it('lists the function keys of each export without calling anything', async () => {
    const { envelope, calls } = await run('/describe')
    expect(envelope).toEqual({
      ok: true,
      result: {
        api: ['plain', 'status', 'record', 'secret', 'undefinedResult'],
        jobs: ['poll', 'stuck', 'boom'],
        events: ['member.joined'],
        tools: ['lookup']
      },
      logs: [],
      usage: { waCalls: 0, wallMs: expect.any(Number) }
    })
    expect(calls).toHaveLength(0)
    expect(KINDS).toContain('describe')
  })

  it('reports a backend without a default export object', async () => {
    const { envelope } = await run('/describe', {}, {}, { backend: null })
    expect(envelope.ok).toBe(false)
    expect(envelope.error.message).toContain('no default export object')
  })
})

describe('prelude entry: api', () => {
  it('passes req = { method, route, query, body, caller } and wraps a plain value as status 200', async () => {
    const { envelope } = await run('/api/plain', {
      call: { method: 'GET', route: 'plain', query: { q: 'hi' }, body: null, caller: { id: 'u-1', username: 'alex', role: 'member' } }
    })
    expect(envelope).toMatchObject({
      ok: true,
      status: 200,
      result: { echo: 'hi', caller: { id: 'u-1', username: 'alex', role: 'member' }, method: 'GET', route: 'plain', body: null }
    })
  })

  it('honours { status, body } and leaves look-alike records alone', async () => {
    const created = await run('/api/status', { call: {} })
    expect(created.envelope).toMatchObject({ ok: true, status: 201, result: { created: true } })
    const record = await run('/api/record', { call: {} })
    expect(record.envelope).toMatchObject({ ok: true, status: 200, result: { status: 'active', count: 2 } })
    const nothing = await run('/api/undefinedResult', { call: {} })
    expect(nothing.envelope).toMatchObject({ ok: true, status: 200, result: null })
  })

  it('gives handlers the declared secrets from env', async () => {
    const { envelope } = await run('/api/secret', { call: {} })
    expect(envelope).toMatchObject({ ok: true, result: 's3cret' })
  })
})

describe('prelude entry: job / event / tool', () => {
  it('job: handler(ctx); Nexow calls go to https://nexow.internal/_wa/<op> with the token', async () => {
    const { envelope, calls } = await run('/job/poll', { call: { name: 'poll' } })
    expect(envelope).toMatchObject({
      ok: true,
      result: { inserted: 'r-1', app: 'dep-7' },
      logs: [{ level: 'info', message: 'polling', time: expect.any(Number) }],
      usage: { waCalls: 2, wallMs: expect.any(Number) }
    })
    expect(envelope.status).toBeUndefined()
    expect(calls).toEqual([
      { url: 'https://nexow.internal/_wa/db', method: 'POST', token: 'tok.sig', body: { op: 'insert', collection: 'prices', data: { p: 1 } } },
      { url: 'https://nexow.internal/_wa/notify', method: 'POST', token: 'tok.sig', body: { notice: { title: 'done' } } }
    ])
  })

  it('without a NEXOW binding (Workers for Platforms) the same calls leave through the global fetch', async () => {
    const realFetch = globalThis.fetch
    const calls: NexowCall[] = []
    globalThis.fetch = (async (req: Request) => {
      calls.push({ url: req.url, method: req.method, token: req.headers.get('x-wa-token'), body: JSON.parse(await req.text()) })
      return new Response(JSON.stringify({ ok: true, result: { id: 'r-1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof globalThis.fetch
    try {
      const { NEXOW: _binding, ...env } = fakeEnv([])
      const handler = createHandler({ loadBackend: async () => backend() })
      const res = await handler(invocation('/job/poll', { call: { name: 'poll' } }), env)
      expect(await res.json()).toMatchObject({ ok: true, result: { inserted: 'r-1', app: 'dep-7' } })
    } finally {
      globalThis.fetch = realFetch
    }
    expect(calls.map((c) => [c.url, c.token])).toEqual([
      ['https://nexow.internal/_wa/db', 'tok.sig'],
      ['https://nexow.internal/_wa/notify', 'tok.sig']
    ])
  })

  it('event: handler(evt, ctx) with evt = body.input', async () => {
    const { envelope } = await run('/event/member.joined', { input: { userId: 'u-9' } })
    expect(envelope).toMatchObject({ ok: true, result: { got: { userId: 'u-9' }, name: 'Hello' } })
  })

  it('tool: handler(input, ctx)', async () => {
    const { envelope } = await run('/tool/lookup', { input: { symbol: 'btc' } })
    expect(envelope).toMatchObject({ ok: true, result: { symbol: 'BTC' } })
  })

  it('a Nexow refusal surfaces as the handler error', async () => {
    const { envelope } = await run('/job/poll', {}, {}, { reply: { ok: false, error: { message: 'collection "prices" is not declared' } } })
    expect(envelope.ok).toBe(false)
    expect(envelope.error.message).toBe('collection "prices" is not declared')
    expect(envelope.usage.waCalls).toBe(1)
  })
})

describe('prelude entry: failures', () => {
  it('missing handler', async () => {
    const { envelope } = await run('/job/nope')
    expect(envelope).toMatchObject({ ok: false, error: { message: 'no job handler named nope' }, logs: [] })
    const api = await run('/api/missing')
    expect(api.envelope.error.message).toBe('no api handler named missing')
    const tool = await run('/tool/')
    expect(tool.envelope.error.message).toContain('missing tool name')
  })

  it('unknown kind and invalid body', async () => {
    const { envelope } = await run('/cron/poll')
    expect(envelope.ok).toBe(false)
    expect(envelope.error.message).toContain('unknown invocation kind "cron"')
    const handler = createHandler({ loadBackend: async () => backend() })
    const res = await handler(new Request('https://w.internal/job/poll', { method: 'POST', body: 'not json' }), fakeEnv([]))
    expect((await res.json()).error.message).toContain('invalid invocation body')
  })

  it('thrown handler → ok:false with message + stack, logs kept', async () => {
    const { envelope } = await run('/job/boom')
    expect(envelope.ok).toBe(false)
    expect(envelope.error.message).toBe('kaboom')
    expect(envelope.error.stack).toContain('kaboom')
  })

  it('a backend that fails to load reports the load error', async () => {
    const handler = createHandler({ loadBackend: async () => { throw new SyntaxError('Unexpected token') } })
    const res = await handler(invocation('/describe'), fakeEnv([]))
    expect((await res.json()).error.message).toContain('Unexpected token')
  })

  it('deadline: x-wa-deadline cuts a stuck handler off with error "timeout"', async () => {
    const started = Date.now()
    const { envelope } = await run('/job/stuck', {}, { 'x-wa-deadline': String(Date.now() + 150) })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(envelope).toMatchObject({ ok: false, error: { message: 'timeout' } })
    expect(envelope.logs.at(-1).message).toContain('exceeded its deadline')
    expect(envelope.usage.wallMs).toBeGreaterThanOrEqual(100)
  })

  it('a non-serialisable result is reported, not thrown', async () => {
    const { envelope } = await run('/tool/lookup', { input: { symbol: 'x' } }, {}, {
      backend: { tools: { lookup: async () => ({ big: 1n }) } }
    })
    expect(envelope.ok).toBe(false)
    expect(envelope.error.message).toContain('not JSON-serializable')
  })
})

describe('prelude entry: declared agents', () => {
  it('an `agent:<key>` job needs no handler: it is one ctx.ai.agent({ agent }) call back to Nitro', async () => {
    const calls: NexowCall[] = []
    const env = { ...fakeEnv(calls, { ok: true, result: { agent: 'trader', text: 'done' } }), WA_MANIFEST: JSON.stringify({ ...MANIFEST, permissions: { ...MANIFEST.permissions, ai: {} } }) }
    const handler = createHandler({ loadBackend: async () => ({}) })
    // The host encodes the name (invokeDeployment: encodeURIComponent), so `:` arrives as %3A.
    const res = await handler(invocation(`/job/${encodeURIComponent('agent:trader')}`, { call: {} }), env)
    const envelope = await res.json()
    expect(envelope.ok).toBe(true)
    expect(envelope.result).toEqual({ agent: 'trader', text: 'done' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toMatch(/\/_wa\/ai\/agent$/)
    expect(calls[0]!.body).toEqual({ req: { agent: 'trader' } })
  })
})
