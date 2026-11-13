// @vitest-environment node
//
// The `_wa/*` gate (server/utils/widgetApps/waAuth.ts): the one place an
// invocation token becomes authority. What matters here is the SHAPE of every
// refusal — a token failing for any reason is the same 401; a missing or paused
// deployment is a 404; a grant the manifest does not carry is a 403 with code
// 'forbidden' — and that the per-jti budget counts calls on THIS token only.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYMENT_ID, deploymentRow, installSigningKey, makeWaEvent, manifest, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: () => fake.db.client
}))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const { defineWaRoute, requireInvocation, WaRefusal } = await import('~~/server/utils/widgetApps/waAuth')

/** A route that answers whatever the handler returns, through the real gate. */
async function call(op: Parameters<typeof defineWaRoute>[0], token: string | null, reqBody: unknown = {}) {
  body = reqBody
  const { event, res } = makeWaEvent(token)
  const envelope = await defineWaRoute(op, async (ctx) => ({ ran: true, user: ctx.userId }))(event)
  return { envelope, status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  installSigningKey()
})

describe('token verification', () => {
  it('a valid token reaches the handler and answers ok with HTTP 200', async () => {
    const r = await call('emit', await mintToken(), { topic: 'x' })
    expect(r.status).toBe(200)
    expect(r.envelope).toEqual({ ok: true, result: { ran: true, user: deploymentRow().deployer_id } })
  })

  it('a missing, tampered, wrong-key or expired token is the SAME 401', async () => {
    const good = await mintToken()
    // Flip the signature's FIRST character, which carries six real bits. The last one
    // doesn't: a 32-byte MAC is 43 base64url chars and the final char's low 2 bits are
    // padding the decoder drops, so rewriting the tail left the MAC intact ~1 run in
    // 1000 — and the "tampered" token verified (CI, PR #289).
    const [claims, mac] = good.split('.') as [string, string]
    const tampered = `${claims}.${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`
    const wrongKey = await mintToken({}, 'another-key')
    const expired = await mintToken({ exp: Date.now() - 1000 }).catch(() => null)
    const cases = [null, 'garbage', tampered, wrongKey]
    for (const token of cases) {
      const r = await call('emit', token, { topic: 'x' })
      expect(r.status).toBe(401)
      expect(r.envelope).toEqual({ ok: false, error: { message: 'invalid invocation token', code: 'unauthorized' } })
    }
    // mint refuses an already-expired exp, so the expired case is a token past its
    // (valid) exp: verify with a clock far ahead is covered in invocationToken.test;
    // here the shape is what matters.
    expect(expired).toBeNull()
  })

  it('503 when the signing key is not configured', async () => {
    const token = await mintToken()
    delete process.env.NUXT_WIDGET_APPS_SIGNING_KEY
    const r = await call('emit', token, { topic: 'x' })
    expect(r.status).toBe(503)
    expect(r.envelope.ok).toBe(false)
  })
})

describe('deployment', () => {
  it('404 when the deployment is missing or not active', async () => {
    rowsIn(fake.db, 'widget_app_deployments')[0]!.status = 'paused'
    const paused = await call('emit', await mintToken(), { topic: 'x' })
    expect(paused.status).toBe(404)
    expect(paused.envelope.error?.code).toBe('notFound')

    installSigningKey() // drop the cached row
    rowsIn(fake.db, 'widget_app_deployments').length = 0
    const missing = await call('emit', await mintToken(), { topic: 'x' })
    expect(missing.status).toBe(404)
  })
})

describe('manifest grants (403 forbidden)', () => {
  const forbidden = (r: { status: number; envelope: { ok: boolean; error?: { code?: string } } }) => {
    expect(r.status).toBe(403)
    expect(r.envelope.ok).toBe(false)
    expect(r.envelope.error?.code).toBe('forbidden')
  }

  it('db: the collection must be declared and not reserved', async () => {
    expect((await call('db', await mintToken(), { collection: 'orders' })).status).toBe(200)
    forbidden(await call('db', await mintToken(), { collection: 'nope' }))
    forbidden(await call('db', await mintToken(), { collection: '_state' }))
    forbidden(await call('db', await mintToken(), {}))
  })

  it('state is always granted (the reserved collection is every deployment\'s)', async () => {
    expect((await call('state', await mintToken(), { op: 'get', key: 'k' })).status).toBe(200)
  })

  it('connection: the id must be in permissions.connections', async () => {
    expect((await call('connection', await mintToken(), { connectionId: 'conn-1' })).status).toBe(200)
    forbidden(await call('connection', await mintToken(), { connectionId: 'conn-2' }))
  })

  it('ai: needs permissions.ai, an AI budget on the token, and depth < 2', async () => {
    expect((await call('ai/chat', await mintToken(), {})).status).toBe(200)
    forbidden(await call('ai/chat', await mintToken({ b: { calls: 4, ai: 0, depth: 0 } }), {}))
    forbidden(await call('ai/agent', await mintToken({ b: { calls: 4, ai: 1, depth: 2 } }), {}))
    rowsIn(fake.db, 'widget_app_deployments')[0]!.manifest = manifest({ permissions: { ai: false } })
    installSigningKey()
    forbidden(await call('ai/chat', await mintToken(), {}))
  })

  it('notify / wallet need their permission; emit never needs one', async () => {
    expect((await call('notify', await mintToken(), {})).status).toBe(200)
    expect((await call('wallet/intent', await mintToken(), {})).status).toBe(200)
    rowsIn(fake.db, 'widget_app_deployments')[0]!.manifest = manifest({ permissions: {} })
    installSigningKey()
    forbidden(await call('notify', await mintToken(), {}))
    forbidden(await call('wallet/verify', await mintToken(), {}))
    expect((await call('emit', await mintToken(), {})).status).toBe(200)
  })

  it('realtime: the channel must be declared with a backend-usable publish policy', async () => {
    expect((await call('realtime', await mintToken(), { channel: 'ticks' })).status).toBe(200)
    expect((await call('realtime', await mintToken(), { channel: 'chat' })).status).toBe(200)
    forbidden(await call('realtime', await mintToken(), { channel: 'secret' }))
    // The host's own channel: declared on the stored manifest, closed to the backend.
    rowsIn(fake.db, 'widget_app_deployments')[0]!.manifest = { ...rowsIn(fake.db, 'widget_app_deployments')[0]!.manifest, channels: { _rows: { subscribe: 'members', publish: 'backend' } } }
    installSigningKey()
    forbidden(await call('realtime', await mintToken(), { channel: '_rows' }))
  })

  it('members: writes need an owner/admin caller or a job/event trigger; reads never do', async () => {
    expect((await call('members', await mintToken(), { op: 'list' })).status).toBe(200)
    forbidden(await call('members', await mintToken({ r: 'member' }), { op: 'setRole' }))
    forbidden(await call('members', await mintToken({ r: 'anon', c: null }), { op: 'setStatus' }))
    expect((await call('members', await mintToken({ r: 'admin' }), { op: 'setRole' })).status).toBe(200)
    expect((await call('members', await mintToken({ r: 'owner' }), { op: 'setStatus' })).status).toBe(200)
    expect((await call('members', await mintToken({ t: 'job', c: null, r: 'owner' }), { op: 'setRole' })).status).toBe(200)
    expect((await call('members', await mintToken({ t: 'event', c: null, r: 'anon' }), { op: 'setStatus' })).status).toBe(200)
  })
})

describe('per-jti call budget (429 budget)', () => {
  it('counts calls on one token and refuses past b.calls; a fresh jti starts over', async () => {
    const token = await mintToken({ b: { calls: 2, ai: 0, depth: 0 } })
    expect((await call('emit', token, {})).status).toBe(200)
    expect((await call('emit', token, {})).status).toBe(200)
    const third = await call('emit', token, {})
    expect(third.status).toBe(429)
    expect(third.envelope.error?.code).toBe('budget')
    // The counter is keyed by jti, not by deployment: another invocation of the
    // same deployment has its own budget.
    const other = await mintToken({ b: { calls: 2, ai: 0, depth: 0 } })
    expect((await call('emit', other, {})).status).toBe(200)
  })

  it('a refused grant does not count against the budget', async () => {
    const token = await mintToken({ b: { calls: 1, ai: 0, depth: 0 } })
    expect((await call('db', token, { collection: 'nope' })).status).toBe(403)
    expect((await call('emit', token, {})).status).toBe(200)
  })
})

describe('envelope', () => {
  it('a handler throw is a 200 ok:false with the message; a WaRefusal keeps its status and code', async () => {
    body = {}
    const { event, res } = makeWaEvent(await mintToken())
    const boom = await defineWaRoute('emit', async () => { throw new Error('kaboom') })(event)
    expect(res.statusCode).toBe(200)
    expect(boom).toEqual({ ok: false, error: { message: 'kaboom' } })

    const two = makeWaEvent(await mintToken())
    const refused = await defineWaRoute('emit', async () => { throw new WaRefusal(200, 'nope', 'rowCap') })(two.event)
    expect(two.res.statusCode).toBe(200)
    expect(refused).toEqual({ ok: false, error: { message: 'nope', code: 'rowCap' } })
  })

  it('a non-object or non-JSON body is a 200 badRequest, before the gate', async () => {
    body = [1, 2]
    const { event } = makeWaEvent(await mintToken())
    const r = await defineWaRoute('emit', async () => 'x')(event)
    expect(r).toEqual({ ok: false, error: { message: 'request body must be a JSON object', code: 'badRequest' } })
  })

  it('requireInvocation returns the deployer as userId', async () => {
    const { event } = makeWaEvent(await mintToken())
    const ctx = await requireInvocation(event, 'emit', {})
    expect(ctx.userId).toBe(deploymentRow().deployer_id)
    expect(ctx.deployment.id).toBe(DEPLOYMENT_ID)
  })
})
