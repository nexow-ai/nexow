// @vitest-environment node
//
// `_wa/notify`: the notice row IS the delivery — a `notice` user_doc for the
// deployer with a server origin and the buildNoticeEvent shape — and push is the
// best-effort extra that must never fail the call.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, DEPLOYMENT_ID, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

const push = vi.hoisted(() => ({
  calls: [] as unknown[],
  fail: false,
  fn: vi.fn(async (_db: unknown, userId: string, message: unknown) => {
    push.calls.push({ userId, message })
    if (push.fail) throw new Error('push down')
    return { sent: 2, failed: 0, removed: 0, skipped: false }
  })
}))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: push.fn }))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const route = (await import('~~/server/routes/_wa/notify.post')).default as unknown as (e: unknown) => Promise<any>

async function notify(notice: unknown) {
  body = { notice }
  const { event, res } = makeWaEvent(await mintToken({ t: 'job', c: null, r: 'owner' }))
  return { envelope: await route(event), status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'user_docs'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  push.calls = []
  push.fail = false
  installSigningKey()
})

describe('_wa/notify', () => {
  it('writes a notice user_doc for the DEPLOYER in the buildNoticeEvent shape, then pushes', async () => {
    const r = await notify({ title: 'Price alert', message: 'BTC crossed 100k', tag: 'btc', data: { symbol: 'BTC', price: 100000, nested: { no: 1 } }, url: '/?widget=widget-1' })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result).toEqual({ id: expect.any(String), pushed: 2 })

    const docs = rowsIn(fake.db, 'user_docs')
    expect(docs).toHaveLength(1)
    const doc = docs[0]!
    expect(doc.user_id).toBe(DEPLOYER)
    expect(doc.collection).toBe('notice')
    expect(doc.doc_id).toBe(r.envelope.result.id)
    expect(doc.origin).toBe('server:widget-app')
    expect(doc.deleted).toBe(false)
    expect(doc.data).toEqual({
      id: r.envelope.result.id,
      at: expect.any(Number),
      level: 'info',
      kind: 'alert',
      source: 'widget-app',
      title: 'Price alert',
      description: 'BTC crossed 100k',
      // scalars only; the nested object is dropped, the deployment is stamped
      meta: { symbol: 'BTC', price: 100000, deploymentId: DEPLOYMENT_ID, app: 'demo' }
    })
    const upsert = fake.db.calls.find((c) => c.table === 'user_docs')!
    expect(upsert.op).toBe('upsert')

    expect(push.calls).toEqual([{
      userId: DEPLOYER,
      message: {
        title: 'Price alert',
        body: 'BTC crossed 100k',
        topic: 'alerts',
        tag: 'btc',
        url: '/?widget=widget-1',
        data: { deploymentId: DEPLOYMENT_ID, symbol: 'BTC', price: 100000 }
      }
    }])
  })

  it('defaults: title = app name, tag = app:<deploymentId>, url = the widget deep link; `body` is accepted for message', async () => {
    const r = await notify({ body: 'hello' })
    expect(r.envelope.ok).toBe(true)
    const msg = (push.calls[0] as { message: Record<string, unknown> }).message
    expect(msg.title).toBe('Demo app')
    expect(msg.tag).toBe(`app:${DEPLOYMENT_ID}`)
    expect(msg.url).toBe('/?widget=widget-1')
    expect(rowsIn(fake.db, 'user_docs')[0]!.data.title).toBe('Demo app')
  })

  it('a push failure never fails the call; an empty notice is badRequest', async () => {
    push.fail = true
    const r = await notify({ message: 'x' })
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result.pushed).toBe(0)
    expect(rowsIn(fake.db, 'user_docs')).toHaveLength(1)

    const empty = await notify({})
    expect(empty.envelope.error.code).toBe('badRequest')
    expect(rowsIn(fake.db, 'user_docs')).toHaveLength(1)
  })

  it('an off-site url is replaced by the widget deep link (notices never link out)', async () => {
    await notify({ message: 'x', url: 'https://evil.example/phish' })
    expect((push.calls[0] as { message: { url: string } }).message.url).toBe('/?widget=widget-1')
  })
})
