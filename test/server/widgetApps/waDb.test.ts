// @vitest-environment node
//
// `_wa/db` and `_wa/state`: what reaches the row RPCs. An insert mints an id when
// the document has none and never stores `id` inside the document; the RPC's
// null-on-cap comes back as code 'rowCap'; `_state` is reachable through the
// state route only; update is get + shallow merge + put through the same cap.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYMENT_ID, MEMBER, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'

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
