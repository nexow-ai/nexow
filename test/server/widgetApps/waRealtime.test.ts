// @vitest-environment node
//
// `_wa/realtime` + publishToChannel: the REST broadcast body — one message,
// `private: true`, the per-channel topic `widget-app:<deploymentId>:<channel>`,
// the service key in both headers — and the size caps that refuse before a
// request leaves. publishToChannel never throws.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYMENT_ID, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const { publishToChannel, REALTIME_MAX_PAYLOAD_BYTES } = await import('~~/server/utils/widgetApps/realtimePublish')
const route = (await import('~~/server/routes/_wa/realtime.post')).default as unknown as (e: unknown) => Promise<any>

const fetchCalls: { url: string; init: RequestInit }[] = []
let fetchStatus = 202
const realFetch = globalThis.fetch

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  installSigningKey()
  fetchCalls.length = 0
  fetchStatus = 202
  process.env.NUXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co/'
  process.env.NUXT_SUPABASE_SECRET_KEY = 'service-key'
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init: init ?? {} })
    return new Response('{}', { status: fetchStatus })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('publishToChannel', () => {
  it('POSTs one private message to /realtime/v1/api/broadcast with the service key', async () => {
    const r = await publishToChannel({ topic: 't', event: 'tick', payload: { p: 1 } })
    expect(r).toEqual({ ok: true, status: 202 })
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0]!.url).toBe('https://proj.supabase.co/realtime/v1/api/broadcast')
    const init = fetchCalls[0]!.init
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ apikey: 'service-key', authorization: 'Bearer service-key', 'content-type': 'application/json' })
    expect(JSON.parse(String(init.body))).toEqual({ messages: [{ topic: 't', event: 'tick', payload: { p: 1 }, private: true }] })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('refuses an oversized payload or an over-long event name before any request', async () => {
    const big = await publishToChannel({ topic: 't', event: 'e', payload: { s: 'x'.repeat(REALTIME_MAX_PAYLOAD_BYTES) } })
    expect(big.ok).toBe(false)
    expect(big.reason).toContain('bytes')
    const long = await publishToChannel({ topic: 't', event: 'e'.repeat(65), payload: null })
    expect(long.ok).toBe(false)
    expect(fetchCalls).toHaveLength(0)
  })

  it('never throws: a non-2xx is { ok:false, status }, a thrown fetch is status 0', async () => {
    fetchStatus = 500
    expect(await publishToChannel({ topic: 't', event: 'e', payload: 1 })).toEqual({ ok: false, status: 500 })
    globalThis.fetch = vi.fn(async () => { throw new Error('ECONNRESET') }) as typeof fetch
    const r = await publishToChannel({ topic: 't', event: 'e', payload: 1 })
    expect(r.ok).toBe(false)
    expect(r.status).toBe(0)
  })

  it('reports an unconfigured server instead of guessing', async () => {
    delete process.env.NUXT_SUPABASE_SECRET_KEY
    const r = await publishToChannel({ topic: 't', event: 'e', payload: 1 })
    expect(r).toEqual({ ok: false, status: 0, reason: 'realtime is not configured on this server' })
  })
})

describe('_wa/realtime route', () => {
  it('publishes on the per-channel private topic', async () => {
    body = { channel: 'ticks', event: 'tick', payload: { p: 1 } }
    const { event, res } = makeWaEvent(await mintToken())
    const envelope = await route(event)
    expect(res.statusCode).toBe(200)
    expect(envelope).toEqual({ ok: true, result: { topic: `widget-app:${DEPLOYMENT_ID}:ticks`, event: 'tick' } })
    // The broadcast carries the client envelope: { payload, from: null, at }.
    const sent = JSON.parse(String(fetchCalls[0]!.init.body)).messages[0]
    expect(sent).toEqual({
      topic: `widget-app:${DEPLOYMENT_ID}:ticks`,
      event: 'tick',
      payload: { payload: { p: 1 }, from: null, at: expect.any(Number) },
      private: true
    })
    expect(Math.abs(sent.payload.at - Date.now())).toBeLessThan(5000)
  })

  it('an undeclared channel is a 403 and nothing is sent; a size refusal is a 200 badRequest', async () => {
    body = { channel: 'secret', event: 'tick', payload: {} }
    const refused = makeWaEvent(await mintToken())
    await route(refused.event)
    expect(refused.res.statusCode).toBe(403)
    expect(fetchCalls).toHaveLength(0)

    body = { channel: 'ticks', event: 'tick', payload: { s: 'x'.repeat(REALTIME_MAX_PAYLOAD_BYTES) } }
    const big = makeWaEvent(await mintToken())
    const envelope = await route(big.event)
    expect(big.res.statusCode).toBe(200)
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('badRequest')
  })
})
