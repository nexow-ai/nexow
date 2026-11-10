// @vitest-environment node
//
// Unit tests for the backend ctx builder (server/widgetApps/prelude/ctx.mjs) — the
// surface a widget app's server code sees. The Nexow side is a fake `nexowFetch`
// that records path, token header and body, so what is under test is the WIRE
// SHAPE every `_wa/*` route will be written against, plus the local refusals the
// prelude makes before any call leaves the Worker: undeclared secrets, undeclared
// egress (incl. IP literals and plain http), the call budget, the log caps.

import { describe, it, expect } from 'vitest'
import {
  buildBackendCtx,
  checkEgress,
  readTokenBudget,
  LOG_MAX_LINES,
  LOG_MAX_BYTES,
  DEFAULT_CALL_BUDGET
} from '~~/server/widgetApps/prelude/ctx.mjs'

interface Captured { path: string; token: string | undefined; contentType: string | undefined; body: any }

const MANIFEST = {
  version: 1,
  slug: 'btc-desk',
  name: 'BTC Desk',
  collections: { orders: { read: 'members', schema: { symbol: 'string' } } },
  channels: { ticks: { subscribe: 'members', publish: 'backend' } },
  permissions: {
    egress: ['api.exchange.com', 'Data.Example.ORG'],
    connections: ['conn-1'],
    ai: { models: ['claude-sonnet-4-5'], maxRounds: 4 },
    notify: true,
    wallet: { receive: 'So11111111111111111111111111111111111111112' }
  },
  secrets: ['EXCHANGE_KEY', 'UNSET_KEY'],
  legacy: { kind: 'bot', id: 'bot-42' }
}

function harness(overrides: Record<string, unknown> = {}, reply: unknown = { ok: true, result: { id: 'row-1' } }) {
  const calls: Captured[] = []
  const nexowFetch = async (path: string, init: any) => {
    calls.push({
      path,
      token: init?.headers?.['x-wa-token'],
      contentType: init?.headers?.['content-type'],
      body: init?.body ? JSON.parse(init.body) : null
    })
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const ctx = buildBackendCtx({
    manifest: MANIFEST,
    deploymentId: 'dep-1',
    env: { EXCHANGE_KEY: 'k-123', WA_MANIFEST: '{}', NEXOW: {}, UNDECLARED: 'nope' },
    token: 'tok.sig',
    call: { name: 'poll', caller: { id: 'u-1', username: 'alex', role: 'owner' } },
    deadlineAt: Date.now() + 5_000,
    nexowFetch,
    ...overrides
  })
  return { ctx, calls }
}

describe('buildBackendCtx: Nexow-backed ops', () => {
  it('db ops POST /_wa/db with the token, JSON content type and an op-shaped body', async () => {
    const { ctx, calls } = harness()
    await ctx.db.insert('orders', { symbol: 'BTC', qty: 1 })
    await ctx.db.get('orders', 'row-1')
    await ctx.db.find('orders', { where: { symbol: 'BTC' }, limit: 5 })
    await ctx.db.update('orders', 'row-1', { qty: 2 })
    await ctx.db.delete('orders', 'row-1')
    await ctx.db.count('orders', { symbol: 'BTC' })

    expect(calls.map((c) => c.path)).toEqual(Array(6).fill('/_wa/db'))
    expect(calls.every((c) => c.token === 'tok.sig' && c.contentType === 'application/json')).toBe(true)
    expect(calls.map((c) => c.body)).toEqual([
      { op: 'insert', collection: 'orders', data: { symbol: 'BTC', qty: 1 } },
      { op: 'get', collection: 'orders', id: 'row-1' },
      { op: 'find', collection: 'orders', query: { where: { symbol: 'BTC' }, limit: 5 } },
      { op: 'update', collection: 'orders', id: 'row-1', patch: { qty: 2 } },
      { op: 'delete', collection: 'orders', id: 'row-1' },
      { op: 'count', collection: 'orders', where: { symbol: 'BTC' } }
    ])
  })

  it('resolves `result` from the envelope and throws error.message on ok:false', async () => {
    const ok = harness()
    await expect(ok.ctx.db.insert('orders', {})).resolves.toEqual({ id: 'row-1' })

    const bad = harness({}, { ok: false, error: { message: 'collection "nope" is not declared', code: 'no_collection' } })
    await expect(bad.ctx.db.insert('nope', {})).rejects.toThrow('collection "nope" is not declared')
  })

  it('state defaults its key to the running handler name', async () => {
    const { ctx, calls } = harness()
    await ctx.state.get()
    await ctx.state.set({ cursor: 7 })
    await ctx.state.set('other', { x: 1 })
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['/_wa/state', { op: 'get', key: 'poll' }],
      ['/_wa/state', { op: 'set', key: 'poll', value: { cursor: 7 } }],
      ['/_wa/state', { op: 'set', key: 'other', value: { x: 1 } }]
    ])
  })

  it('sinkInsert takes (id, table, rows) and (id, params), and refuses rows that are not an array', async () => {
    const { ctx, calls } = harness()
    await ctx.connections.sinkInsert('conn-1', 'alerts', [{ topic: 't' }])
    await ctx.connections.sinkInsert('conn-1', { table: 'alerts', rows: [{ topic: 't' }], venue: 'postgres' })
    expect(calls.map((c) => c.body)).toEqual([
      { method: 'sinkInsert', connectionId: 'conn-1', params: { table: 'alerts', rows: [{ topic: 't' }] } },
      { method: 'sinkInsert', connectionId: 'conn-1', params: { table: 'alerts', rows: [{ topic: 't' }], venue: 'postgres' } }
    ])
    await expect(ctx.connections.sinkInsert('conn-1', 'alerts')).rejects.toThrow('rows must be an array')
    await expect(ctx.connections.sinkInsert('conn-9', 'alerts', [])).rejects.toThrow('permissions.connections')
    expect(calls).toHaveLength(2)
  })

  it('connections: generic call + named sugar, only for declared connection ids', async () => {
    const { ctx, calls } = harness()
    await ctx.connections.call('ticker', 'conn-1', { symbol: 'BTCUSDT' })
    await ctx.connections.history('conn-1', { symbol: 'BTCUSDT', interval: '1h' })
    await ctx.connections.sinkInsert('conn-1', { table: 't', rows: [] })
    expect(calls.map((c) => c.body)).toEqual([
      { method: 'ticker', connectionId: 'conn-1', params: { symbol: 'BTCUSDT' } },
      { method: 'history', connectionId: 'conn-1', params: { symbol: 'BTCUSDT', interval: '1h' } },
      { method: 'sinkInsert', connectionId: 'conn-1', params: { table: 't', rows: [] } }
    ])
    expect(calls.every((c) => c.path === '/_wa/connection')).toBe(true)
    await expect(ctx.connections.account('conn-9')).rejects.toThrow('permissions.connections')
    expect(calls).toHaveLength(3)
  })

  it('ai / notify / emit / realtime / members / wallet hit their routes', async () => {
    const { ctx, calls } = harness()
    await ctx.ai.chat({ messages: [] })
    await ctx.ai.agent({ goal: 'x' })
    await ctx.notify({ title: 'hi' })
    await ctx.notify('plain')
    await ctx.emit('bot:42', { close: 1 })
    await ctx.realtime.publish('ticks', 'tick', { p: 1 })
    await ctx.members.list({ status: 'active' })
    await ctx.members.get('u-2')
    await ctx.members.setRole('u-2', 'admin')
    await ctx.members.setStatus('u-2', 'banned')
    await ctx.wallet.createIntent({ amountUsdc: 1 })
    await ctx.wallet.verify({ paymentId: 'p', signature: 's' })
    expect(calls.map((c) => c.path)).toEqual([
      '/_wa/ai/chat', '/_wa/ai/agent', '/_wa/notify', '/_wa/notify', '/_wa/emit', '/_wa/realtime',
      '/_wa/members', '/_wa/members', '/_wa/members', '/_wa/members', '/_wa/wallet/intent', '/_wa/wallet/verify'
    ])
    expect(calls[3]!.body).toEqual({ notice: { message: 'plain' } })
    expect(calls[4]!.body).toEqual({ topic: 'bot:42', payload: { close: 1 } })
    expect(calls[5]!.body).toEqual({ channel: 'ticks', event: 'tick', payload: { p: 1 } })
    expect(calls[8]!.body).toEqual({ op: 'setRole', userId: 'u-2', role: 'admin' })
  })

  it('refuses locally what the manifest does not grant (no call leaves)', async () => {
    const { ctx, calls } = harness({ manifest: { ...MANIFEST, permissions: { egress: [] }, channels: {} } })
    await expect(ctx.ai.chat({})).rejects.toThrow('permissions.ai')
    await expect(ctx.notify({})).rejects.toThrow('permissions.notify')
    await expect(ctx.wallet.verify({})).rejects.toThrow('permissions.wallet')
    await expect(ctx.realtime.publish('ticks', 'e', {})).rejects.toThrow('not declared')
    await expect(ctx.connections.history('conn-1', {})).rejects.toThrow('permissions.connections')
    expect(calls).toHaveLength(0)
  })

  it('surfaces an unreachable Nexow and a non-JSON answer as legible errors', async () => {
    const down = buildBackendCtx({ manifest: MANIFEST, nexowFetch: async () => { throw new Error('ECONNREFUSED') } })
    await expect(down.db.count('orders')).rejects.toThrow('nexow db unreachable: ECONNREFUSED')
    const html = buildBackendCtx({ manifest: MANIFEST, nexowFetch: async () => new Response('<html>', { status: 502 }) })
    await expect(html.db.count('orders')).rejects.toThrow('HTTP 502')
  })
})

describe('buildBackendCtx: secrets gate', () => {
  it('returns a declared, bound secret', () => {
    const { ctx } = harness()
    expect(ctx.secrets.get('EXCHANGE_KEY')).toBe('k-123')
  })

  it('refuses names outside manifest.secrets even when env has them, and platform bindings', () => {
    const { ctx } = harness()
    expect(() => ctx.secrets.get('UNDECLARED')).toThrow('not declared in app.json "secrets"')
    expect(() => ctx.secrets.get('WA_MANIFEST')).toThrow('not declared')
    expect(() => ctx.secrets.get('NEXOW')).toThrow('not declared')
  })

  it('names the fix when a declared secret has no value', () => {
    const { ctx } = harness()
    expect(() => ctx.secrets.get('UNSET_KEY')).toThrow('declared but has no value')
  })
})

describe('buildBackendCtx: http egress', () => {
  it('checkEgress: https + declared hostname only; refuses http, IP literals, localhost, undeclared', () => {
    const hosts = ['api.exchange.com']
    expect(checkEgress('https://api.exchange.com/v1/ticker?x=1', hosts).ok).toBe(true)
    expect(checkEgress('https://API.EXCHANGE.COM/', hosts).ok).toBe(true)
    expect(checkEgress('http://api.exchange.com/', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('only https') })
    expect(checkEgress('https://1.2.3.4/', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('IP literal') })
    expect(checkEgress('https://0x7f000001/', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('IP literal') })
    expect(checkEgress('https://[::1]/', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('IP literal') })
    expect(checkEgress('https://localhost/', hosts)).toMatchObject({ ok: false })
    expect(checkEgress('https://evil.com/', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('permissions.egress') })
    expect(checkEgress('not a url', hosts)).toMatchObject({ ok: false, reason: expect.stringContaining('invalid URL') })
    expect(checkEgress('https://api.exchange.com/', undefined as never)).toMatchObject({ ok: false })
  })

  it('ctx.http refuses before fetching and uses the platform fetch when allowed', async () => {
    const { ctx } = harness()
    const seen: string[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: any) => {
      seen.push(String(input))
      return new Response('ok')
    }) as typeof fetch
    try {
      await expect(ctx.http('http://api.exchange.com/')).rejects.toThrow('http refused: only https')
      await expect(ctx.http('https://10.0.0.1/')).rejects.toThrow('IP literal')
      await expect(ctx.http('https://other.example/')).rejects.toThrow('permissions.egress')
      // Mixed-case declaration matches case-insensitively (hostnames are).
      const res = await ctx.http('https://data.example.org/feed')
      expect(await res.text()).toBe('ok')
      expect(seen).toEqual(['https://data.example.org/feed'])
      expect(ctx.__.usage()).toEqual({ waCalls: 0, httpCalls: 1 })
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe('buildBackendCtx: logs, budget, identity', () => {
  it('log(level, message) / log(message) buffer with level + time; objects are JSON', () => {
    const { ctx } = harness()
    ctx.log('hello')
    ctx.log('warn', 'careful')
    ctx.log('log', { a: 1 })
    ctx.log({ b: 2 })
    const lines = ctx.__.logs()
    expect(lines.map((l: any) => [l.level, l.message])).toEqual([
      ['info', 'hello'], ['warn', 'careful'], ['info', '{"a":1}'], ['info', '{"b":2}']
    ])
    expect(lines.every((l: any) => typeof l.time === 'number')).toBe(true)
    expect(Object.keys(ctx)).not.toContain('__')
  })

  it('caps the buffer at LOG_MAX_LINES and appends one truncation marker', () => {
    const { ctx } = harness()
    for (let i = 0; i < LOG_MAX_LINES + 25; i++) ctx.log(`line ${i}`)
    const lines = ctx.__.logs()
    expect(lines).toHaveLength(LOG_MAX_LINES + 1)
    expect(lines.at(-1).message).toContain('25 more line(s) dropped')
  })

  it('caps the buffer by bytes before the line cap is reached', () => {
    const { ctx } = harness()
    const big = 'x'.repeat(1500)
    for (let i = 0; i < 40; i++) ctx.log(big)
    const lines = ctx.__.logs()
    const kept = lines.length - 1
    expect(kept).toBeLessThan(40)
    expect(kept * (1500 + 24)).toBeLessThanOrEqual(LOG_MAX_BYTES)
    expect(lines.at(-1).level).toBe('warn')
  })

  it('mirrors accepted lines to the optional sink and survives a throwing sink', () => {
    const mirrored: string[] = []
    const { ctx } = harness({ log: (e: any) => { mirrored.push(e.message); throw new Error('mirror broke') } })
    expect(() => ctx.log('a')).not.toThrow()
    expect(mirrored).toEqual(['a'])
  })

  it('refuses the call past budget.calls with a legible error and counts usage', async () => {
    const { ctx, calls } = harness({ budget: { calls: 2 } })
    await ctx.db.count('orders')
    await ctx.db.count('orders')
    await expect(ctx.db.count('orders')).rejects.toThrow('call budget exhausted: this invocation may make at most 2 Nexow calls')
    expect(calls).toHaveLength(2)
    expect(ctx.__.usage().waCalls).toBe(2)
  })

  it('readTokenBudget reads b.calls from the unverified head, defaulting otherwise', () => {
    const head = Buffer.from(JSON.stringify({ v: 1, b: { calls: 7 } })).toString('base64url')
    expect(readTokenBudget(`${head}.sig`)).toEqual({ calls: 7 })
    expect(readTokenBudget('garbage')).toEqual({ calls: DEFAULT_CALL_BUDGET })
    expect(readTokenBudget(undefined)).toEqual({ calls: DEFAULT_CALL_BUDGET })
    const zero = Buffer.from(JSON.stringify({ b: { calls: 0 } })).toString('base64url')
    expect(readTokenBudget(`${zero}.x`)).toEqual({ calls: DEFAULT_CALL_BUDGET })
  })

  it('exposes auth, app (incl. legacyId) and the deadline', () => {
    const { ctx } = harness()
    expect(ctx.auth).toEqual({ id: 'u-1', username: 'alex', role: 'owner' })
    expect(ctx.app).toEqual({ id: 'dep-1', name: 'BTC Desk', slug: 'btc-desk', legacyId: 'bot-42' })
    expect(Object.isFrozen(ctx.app)).toBe(true)
    expect(typeof ctx.deadline).toBe('number')

    const anon = buildBackendCtx({ manifest: { ...MANIFEST, legacy: undefined }, env: { WA_DEPLOYMENT_ID: 'dep-2' }, nexowFetch: async () => new Response('{}') })
    expect(anon.auth).toBeNull()
    expect(anon.app.legacyId).toBeNull()
    expect(anon.app.id).toBe('dep-2')
  })
})
