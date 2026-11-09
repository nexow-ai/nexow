// @vitest-environment node
//
// `_wa/db` and `_wa/state`: what reaches the row RPCs. An insert mints an id when
// the document has none and never stores `id` inside the document; the RPC's
// null-on-cap comes back as code 'rowCap'; `_state` is reachable through the
// state route only; update is get + shallow merge + put through the same cap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYMENT_ID, MEMBER, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'
import { __resetRowsPing } from '~~/server/utils/widgetApps/realtimePublish'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const dbRoute = (await import('~~/server/routes/_wa/db.post')).default as unknown as (e: unknown) => Promise<any>
const stateRoute = (await import('~~/server/routes/_wa/state.post')).default as unknown as (e: unknown) => Promise<any>

/** An in-memory `widget_app_rows_put`: stores `{id, data}` per (collection, id);
 *  answers null when the live count would exceed the cap. */
function installRowsRpc(opts: { capHit?: boolean } = {}) {
  const store = rowsIn(fake.db, 'widget_app_rows')
  fake.db.rpc.widget_app_rows_put = (args) => {
    const existing = store.find((r) => r.collection === args.p_collection && r.id === args.p_id && !r.deleted)
    if (!existing && (opts.capHit || store.filter((r) => !r.deleted).length >= Number(args.p_row_cap))) return null
    if (existing) existing.data = args.p_data
    else store.push({ deployment_id: args.p_deployment, collection: args.p_collection, id: args.p_id, data: args.p_data, created_by: args.p_created_by, deleted: false })
    return { id: args.p_id, data: args.p_data, createdBy: args.p_created_by, createdAt: 't', updatedAt: 't' }
  }
  fake.db.rpc.widget_app_rows_delete = (args) => {
    const hit = store.find((r) => r.collection === args.p_collection && r.id === args.p_id && !r.deleted)
    if (hit) hit.deleted = true
    return !!hit
  }
  fake.db.rpc.widget_app_rows_find = (args) =>
    store.filter((r) => r.collection === args.p_collection && !r.deleted).slice(0, Number(args.p_limit)).map((r) => ({ id: r.id, data: r.data, createdBy: null, createdAt: 't', updatedAt: 't' }))
  fake.db.rpc.widget_app_rows_count = (args) => store.filter((r) => r.collection === args.p_collection && !r.deleted).length
}

async function db(reqBody: unknown, token?: string) {
  body = reqBody
  const { event, res } = makeWaEvent(token ?? await mintToken({ b: { calls: 50, ai: 0, depth: 0 } }))
  return { envelope: await dbRoute(event), status: res.statusCode }
}
async function state(reqBody: unknown) {
  body = reqBody
  const { event, res } = makeWaEvent(await mintToken({ n: 'poll', t: 'job', c: null, r: 'owner', b: { calls: 50, ai: 0, depth: 0 } }))
  return { envelope: await stateRoute(event), status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_rows'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow({ limits: { rows: 2 } }))
  installRowsRpc()
  installSigningKey()
  __resetRowsPing()
})

describe('_wa/db insert', () => {
  it('mints a uuid when data has no id, stores the document WITHOUT the id key, and tags the caller', async () => {
    const r = await db({ op: 'insert', collection: 'orders', data: { symbol: 'BTC', qty: 1 } })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(r.envelope.result).toEqual({ symbol: 'BTC', qty: 1, id: r.envelope.result.id })
    const put = fake.db.rpcCalls.find((c) => c.fn === 'widget_app_rows_put')!
    expect(put.args).toEqual({
      p_deployment: DEPLOYMENT_ID,
      p_collection: 'orders',
      p_id: r.envelope.result.id,
      p_data: { symbol: 'BTC', qty: 1 },
      p_created_by: MEMBER,
      p_row_cap: 2
    })
  })

  it('keeps a caller-supplied id (an idempotent upsert by key)', async () => {
    const r = await db({ op: 'insert', collection: 'orders', data: { id: 'ord-1', qty: 1 } })
    expect(r.envelope.result).toEqual({ qty: 1, id: 'ord-1' })
    expect(fake.db.rpcCalls[0]!.args.p_id).toBe('ord-1')
    expect(fake.db.rpcCalls[0]!.args.p_data).toEqual({ qty: 1 })
  })

  it('the RPC answering null is code rowCap, HTTP 200', async () => {
    installRowsRpc({ capHit: true })
    const r = await db({ op: 'insert', collection: 'orders', data: { qty: 1 } })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(false)
    expect(r.envelope.error.code).toBe('rowCap')
    expect(r.envelope.error.message).toContain('at most 2 rows')
  })

  it('refuses a non-object or oversized document before any RPC', async () => {
    expect((await db({ op: 'insert', collection: 'orders', data: 'nope' })).envelope.error.code).toBe('badRequest')
    expect((await db({ op: 'insert', collection: 'orders', data: { blob: 'x'.repeat(17 * 1024) } })).envelope.error.code).toBe('rowTooLarge')
    expect(fake.db.rpcCalls).toHaveLength(0)
  })
})

describe('_wa/db get / find / update / delete / count', () => {
  it('get reads a live row and ignores tombstones', async () => {
    rowsIn(fake.db, 'widget_app_rows').push(
      { deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'a', data: { qty: 1 }, deleted: false },
      { deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'gone', data: { qty: 9 }, deleted: true }
    )
    expect((await db({ op: 'get', collection: 'orders', id: 'a' })).envelope.result).toEqual({ qty: 1, id: 'a' })
    expect((await db({ op: 'get', collection: 'orders', id: 'gone' })).envelope.result).toBeNull()
  })

  it('find bounds limit/offset and shapes the RPC records as documents', async () => {
    rowsIn(fake.db, 'widget_app_rows').push({ deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'a', data: { qty: 1 }, deleted: false })
    const r = await db({ op: 'find', collection: 'orders', query: { where: { qty: { op: 'gte', value: 1 } }, sort: '-qty', limit: 9999, offset: -4 } })
    expect(r.envelope.result).toEqual([{ qty: 1, id: 'a' }])
    const find = fake.db.rpcCalls.find((c) => c.fn === 'widget_app_rows_find')!
    expect(find.args).toEqual({
      p_deployment: DEPLOYMENT_ID, p_collection: 'orders',
      p_where: { qty: { op: 'gte', value: 1 } }, p_sort: '-qty', p_limit: 200, p_offset: 0
    })
  })

  it('update = get + shallow merge + put; a missing row is notFound', async () => {
    rowsIn(fake.db, 'widget_app_rows').push({ deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'a', data: { qty: 1, symbol: 'BTC' }, deleted: false })
    const r = await db({ op: 'update', collection: 'orders', id: 'a', patch: { qty: 2 } })
    expect(r.envelope.result).toEqual({ qty: 2, symbol: 'BTC', id: 'a' })
    expect(fake.db.rpcCalls.find((c) => c.fn === 'widget_app_rows_put')!.args.p_data).toEqual({ qty: 2, symbol: 'BTC' })
    expect((await db({ op: 'update', collection: 'orders', id: 'zz', patch: { qty: 2 } })).envelope.error.code).toBe('notFound')
  })

  it('delete and count go to their RPCs', async () => {
    rowsIn(fake.db, 'widget_app_rows').push({ deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'a', data: {}, deleted: false })
    expect((await db({ op: 'count', collection: 'orders', where: {} })).envelope.result).toBe(1)
    expect((await db({ op: 'delete', collection: 'orders', id: 'a' })).envelope.result).toEqual({ deleted: true })
    expect((await db({ op: 'delete', collection: 'orders', id: 'a' })).envelope.result).toEqual({ deleted: false })
    expect((await db({ op: 'count', collection: 'orders', where: {} })).envelope.result).toBe(0)
  })

  it('an unknown op is badRequest', async () => {
    expect((await db({ op: 'truncate', collection: 'orders' })).envelope.error.code).toBe('badRequest')
  })
})

describe('_wa/db where and sort reach the RPC in the one form the SQL reads', () => {
  const findArgs = async (query: unknown) => {
    const r = await db({ op: 'find', collection: 'orders', query })
    expect(r.envelope.ok, JSON.stringify(r.envelope)).toBe(true)
    return fake.db.rpcCalls.at(-1)!.args
  }

  it.each([
    ['equality', { symbol: 'BTC' }, { symbol: 'BTC' }],
    ['op form', { qty: { op: 'gt', value: 10 } }, { qty: { op: 'gt', value: 10 } }],
    ['shorthand', { qty: { gt: 10 } }, { qty: { op: 'gt', value: 10 } }],
    ['shorthand eq', { qty: { eq: 1 } }, { qty: { op: 'eq', value: 1 } }],
    ['shorthand in', { qty: { in: [1, 2] } }, { qty: { op: 'in', value: [1, 2] } }],
    ['shorthand contains', { tags: { contains: ['a'] } }, { tags: { op: 'contains', value: ['a'] } }],
    ['plain object stays containment', { meta: { venue: 'x' } }, { meta: { venue: 'x' } }],
    ['empty object stays containment', { meta: {} }, { meta: {} }],
    ['null', { closed: null }, { closed: null }]
  ])('%s', async (_label, where, expected) => {
    expect((await findArgs({ where })).p_where).toEqual(expected)
  })

  it('count normalizes the same way', async () => {
    await db({ op: 'count', collection: 'orders', where: { qty: { gte: 1 } } })
    expect(fake.db.rpcCalls.at(-1)!.args.p_where).toEqual({ qty: { op: 'gte', value: 1 } })
  })

  it.each([
    ['find', (where: unknown) => ({ op: 'find', collection: 'orders', query: { where } })],
    ['count', (where: unknown) => ({ op: 'count', collection: 'orders', where })]
  ])('%s refuses what the SQL cannot run, by name, before any RPC', async (_op, req) => {
    for (const [where, named] of [
      [{ name: { like: 'a%' } }, "'like'"],
      [{ qty: { $gt: 1 } }, "'$gt'"],
      [{ qty: { op: 'nope', value: 1 } }, "'nope'"],
      [{ qty: { gt: 1, lt: 5 } }, 'one operator per field'],
      [{ qty: { op: 'gt' } }, 'needs a value'],
      [{ qty: { in: 3 } }, 'array'],
      [{ 'a b': 1 }, "'a b'"],
      [{ id: 'a' }, 'where.id'],
      [['qty', 1], 'must be an object'],
      ['qty', 'must be an object']
    ] as const) {
      const r = await db(req(where))
      expect(r.envelope.ok, JSON.stringify(where)).toBe(false)
      expect(r.envelope.error.code).toBe('badRequest')
      expect(r.envelope.error.message).toContain(named)
    }
    expect(fake.db.rpcCalls).toHaveLength(0)
  })

  it('a field named __proto__ stays in the filter rather than dropping out of it', async () => {
    const where = JSON.parse('{"__proto__": 1}')
    expect(JSON.stringify((await findArgs({ where })).p_where)).toBe('{"__proto__":1}')
  })

  it.each([
    ['createdAt', 'created_at'],
    ['-createdAt', '-created_at'],
    ['updatedAt', 'updated_at'],
    ['-updatedAt', '-updated_at'],
    ['created_at', 'created_at'],
    ['-id', '-id'],
    ['-qty', '-qty'],
    ['qty', 'qty']
  ])('sort %s reaches the RPC as %s', async (sort, expected) => {
    expect((await findArgs({ sort })).p_sort).toBe(expected)
  })

  it('refuses a sort the SQL would refuse, and a non-object query', async () => {
    for (const query of [{ sort: 'a b' }, { sort: 'price.desc,id' }, { sort: 42 }, { sort: { field: 'qty' } }, 'open']) {
      const r = await db({ op: 'find', collection: 'orders', query })
      expect(r.envelope.error.code, JSON.stringify(query)).toBe('badRequest')
    }
    expect(fake.db.rpcCalls).toHaveLength(0)
  })
})

describe('_wa/db pings the Data tab after a write', () => {
  const realFetch = globalThis.fetch
  const sent: { topic: string; event: string; payload: unknown; private: boolean }[] = []
  let fetchImpl: () => Promise<Response>

  beforeEach(() => {
    sent.length = 0
    fetchImpl = async () => new Response('{}', { status: 202 })
    process.env.NUXT_SUPABASE_SECRET_KEY = 'service-key'
    globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(...JSON.parse(String(init?.body)).messages)
      return fetchImpl()
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    delete process.env.NUXT_SUPABASE_SECRET_KEY
  })

  it('sends one private broadcast on the reserved topic, carrying no row contents', async () => {
    await db({ op: 'insert', collection: 'orders', data: { symbol: 'SECRET-ROW' } })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ topic: `widget-app:${DEPLOYMENT_ID}:_rows`, event: 'changed', private: true })
    expect(JSON.stringify(sent[0])).not.toContain('SECRET-ROW')
    expect(JSON.stringify(sent[0])).not.toContain('orders')
    expect((sent[0]!.payload as { payload: unknown }).payload).toBeNull()
  })

  it('reads and failed writes send nothing; update and a real delete do', async () => {
    rowsIn(fake.db, 'widget_app_rows').push({ deployment_id: DEPLOYMENT_ID, collection: 'orders', id: 'a', data: {}, deleted: false })
    await db({ op: 'get', collection: 'orders', id: 'a' })
    await db({ op: 'find', collection: 'orders', query: {} })
    await db({ op: 'count', collection: 'orders', where: {} })
    await db({ op: 'delete', collection: 'orders', id: 'never-existed' })
    installRowsRpc({ capHit: true })
    await db({ op: 'insert', collection: 'orders', data: { qty: 1 } })
    expect(sent).toHaveLength(0)

    installRowsRpc()
    await db({ op: 'update', collection: 'orders', id: 'a', patch: { qty: 2 } })
    expect(sent).toHaveLength(1)
    __resetRowsPing()
    await db({ op: 'delete', collection: 'orders', id: 'a' })
    expect(sent).toHaveLength(2)
  })

  it('a burst pings once per window', async () => {
    fake.db.rpc.widget_app_rows_put = (args) => ({ id: args.p_id, data: args.p_data })
    for (let i = 0; i < 5; i++) await db({ op: 'insert', collection: 'orders', data: { i } })
    expect(sent).toHaveLength(1)
  })

  it('a failing ping neither fails the write nor rejects unhandled', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchImpl = async () => { throw new Error('realtime down') }
    const r = await db({ op: 'insert', collection: 'orders', data: { qty: 1 } })
    expect(r.envelope.ok).toBe(true)
  })

  it('does not hold the response open for the ping, and hands it to waitUntil', async () => {
    let release = () => {}
    fetchImpl = () => new Promise((resolve) => { release = () => resolve(new Response('{}', { status: 202 })) })
    const waited: Promise<unknown>[] = []
    body = { op: 'insert', collection: 'orders', data: { qty: 1 } }
    const { event } = makeWaEvent(await mintToken({ b: { calls: 50, ai: 0, depth: 0 } }))
    Object.assign(event, { waitUntil: (p: Promise<unknown>) => waited.push(p) })
    const envelope = await dbRoute(event)
    expect(envelope.ok).toBe(true)
    expect(waited).toHaveLength(1)
    release()
    await waited[0]
  })
})

describe('_wa/state', () => {
  it('`_state` is unreachable through the db route (403) and reachable through state only', async () => {
    const viaDb = await db({ op: 'get', collection: '_state', id: 'poll' })
    expect(viaDb.status).toBe(403)

    expect((await state({ op: 'get', key: 'poll' })).envelope.result).toBeNull()
    const set = await state({ op: 'set', key: 'poll', value: { cursor: 7 } })
    expect(set.envelope).toEqual({ ok: true, result: { key: 'poll' } })
    const put = fake.db.rpcCalls.find((c) => c.fn === 'widget_app_rows_put')!
    expect(put.args.p_collection).toBe('_state')
    expect(put.args.p_id).toBe('poll')
    expect(put.args.p_data).toEqual({ value: { cursor: 7 } })
    expect(put.args.p_created_by).toBeNull()
    expect((await state({ op: 'get', key: 'poll' })).envelope.result).toEqual({ cursor: 7 })
  })

  it('scalars and null round-trip; the key is bounded', async () => {
    await state({ op: 'set', key: 'n', value: 42 })
    expect((await state({ op: 'get', key: 'n' })).envelope.result).toBe(42)
    await state({ op: 'set', key: 'z', value: null })
    expect((await state({ op: 'get', key: 'z' })).envelope.result).toBeNull()
    expect((await state({ op: 'get', key: 'k'.repeat(129) })).envelope.error.code).toBe('badRequest')
  })
})
