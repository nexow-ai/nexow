// @vitest-environment node
//
// POST /api/widgets/api/records — the Data tab's door into widget_api_records.
//
// That table has RLS on and NO read policy: rows a public POST endpoint stored can hold
// anything a stranger typed, and only the widget's owner may see them. This route reads
// with the service role, so the owner check here is the whole boundary. Pinned:
//
//   * signed out → 401 before any read;
//   * another account (an installed copy keeps its author's lineage) → `forbidden` on
//     collections, 403 on every row op, and no row is ever selected;
//   * no published API → `unpublished` / 404;
//   * reads stay inside this lineage + collection, sort/filter field names are refused
//     unless they are a column or a plain identifier (they are interpolated into
//     `data->>field`), and the page size is capped;
//   * writes go through the executor's RPCs with the OWNER as `p_by` and the
//     provenance keys stripped; the quota refusal is an answer, not a 500.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

type Row = Record<string, any>

const db = vi.hoisted(() => ({
  user: 'alice' as string | null,
  apis: [] as Row[],
  records: [] as Row[],
  selects: [] as { table: string, filters: [string, unknown][], range?: [number, number], order?: string }[],
  rpc: [] as { fn: string, args: Row }[],
  rpcAnswer: { data: true, error: null } as { data: unknown, error: { code?: string, message?: string } | null }
}))

function valueAt(row: Row, col: string): unknown {
  if (col.startsWith('data->>')) {
    const v = row.data?.[col.slice(7)]
    return v === undefined || v === null ? null : String(v)
  }
  return row[col]
}

function query(table: string, opts?: { count?: string, head?: boolean }) {
  const rec = { table, filters: [] as [string, unknown][], range: undefined as [number, number] | undefined, order: undefined as string | undefined }
  db.selects.push(rec)
  let limitN: number | null = null
  let single = false
  let asc = true
  const run = () => {
    const source = table === 'widget_apis' ? db.apis : db.records
    let rows = source.filter((r) => rec.filters.every(([c, v]) => valueAt(r, c) === v))
    if (rec.order) {
      const col = rec.order
      rows = [...rows].sort((a, b) => String(valueAt(a, col) ?? '').localeCompare(String(valueAt(b, col) ?? '')) * (asc ? 1 : -1))
    }
    const count = rows.length
    if (rec.range) rows = rows.slice(rec.range[0], rec.range[1] + 1)
    if (limitN !== null) rows = rows.slice(0, limitN)
    if (single) return { data: rows[0] ?? null, error: null }
    return { data: opts?.head ? null : rows.map((r) => ({ ...r })), error: null, count: opts?.count ? count : null }
  }
  const q: any = {
    eq(col: string, value: unknown) { rec.filters.push([col, value]); return q },
    order(col: string, o?: { ascending?: boolean }) { rec.order = col; asc = o?.ascending !== false; return q },
    range(from: number, to: number) { rec.range = [from, to]; return q },
    limit(n: number) { limitN = n; return q },
    maybeSingle() { single = true; return q },
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(run()).then(resolve, reject)
    }
  }
  return q
}

vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: vi.fn(() => ({
    from: (table: string) => ({ select: (_cols: string, opts?: { count?: string, head?: boolean }) => query(table, opts) }),
    rpc: vi.fn(async (fn: string, args: Row) => { db.rpc.push({ fn, args }); return db.rpcAnswer })
  })),
  serverSupabaseUser: vi.fn(async () => null)
}))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => db.user)
}))

type Handler = (event: unknown) => Promise<any>
let handler: Handler
let body: unknown = {}

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => body
  handler = (await import('~~/server/api/widgets/api/records.post')).default as Handler
})

function call(b: Row) {
  body = { lineageId: 'lin-1', ...b }
  return handler({})
}

async function refusal(b: Row): Promise<number> {
  try {
    await call(b)
  } catch (e) {
    return (e as { statusCode: number }).statusCode
  }
  throw new Error('expected a refusal')
}

const row = (collection: string, key: string, data: Row, at: string, by: string | null = null) =>
  ({ lineage_id: 'lin-1', collection, key, data, created_by: by, created_at: at, updated_at: at })

beforeEach(() => {
  db.user = 'alice'
  db.apis = [{ lineage_id: 'lin-1', owner_id: 'alice' }]
  db.records = [
    row('waitlist', 'k1', { email: 'a@x.io', plan: 'pro' }, '2026-11-01T00:00:00Z'),
    row('waitlist', 'k2', { email: 'b@x.io', plan: 'free' }, '2026-11-02T00:00:00Z', 'bob'),
    row('waitlist', 'k3', { email: 'c@x.io', plan: 'pro' }, '2026-11-03T00:00:00Z'),
    row('old_votes', 'v1', { n: 1 }, '2026-10-01T00:00:00Z'),
    { ...row('waitlist', 'z9', { email: 'theirs@x.io' }, '2026-11-04T00:00:00Z'), lineage_id: 'lin-other' }
  ]
  db.selects = []
  db.rpc = []
  db.rpcAnswer = { data: true, error: null }
})

describe('who may ask', () => {
  it('refuses a signed-out caller before reading anything', async () => {
    db.user = null
    expect(await refusal({ op: 'collections' })).toBe(401)
    expect(db.selects).toHaveLength(0)
  })

  it('another account gets `forbidden` and never a row — an installed copy keeps its author\'s lineage', async () => {
    db.user = 'mallory'
    expect(await call({ op: 'collections', declared: ['waitlist'] })).toEqual({ state: 'forbidden', collections: [] })
    expect(await refusal({ op: 'list', collection: 'waitlist' })).toBe(403)
    expect(await refusal({ op: 'delete', collection: 'waitlist', key: 'k1' })).toBe(403)
    expect(await refusal({ op: 'put', collection: 'waitlist', key: 'k1', data: {} })).toBe(403)
    expect(db.selects.every((s) => s.table === 'widget_apis')).toBe(true)
    expect(db.rpc).toHaveLength(0)
  })

  it('no published API: `unpublished` for the tab, 404 for a row op', async () => {
    db.apis = []
    expect(await call({ op: 'collections' })).toEqual({ state: 'unpublished', collections: [] })
    expect(await refusal({ op: 'list', collection: 'waitlist' })).toBe(404)
  })

  it('refuses an unknown op and a malformed collection name', async () => {
    expect(await refusal({ op: 'drop' })).toBe(400)
    expect(await refusal({ op: 'list', collection: 'Bad Name;' })).toBe(400)
  })
})

describe('collections', () => {
  it('lists the declared ones first, then the ones rows turn up in, each with its count', async () => {
    const out = await call({ op: 'collections', declared: ['waitlist', 'scores', 'NOT ok'] })
    expect(out.state).toBe('ok')
    expect(out.collections).toEqual([
      { name: 'waitlist', count: 3 },
      { name: 'scores', count: 0 },
      { name: 'old_votes', count: 1 }
    ])
  })
})

describe('list', () => {
  it('reads one collection of this lineage, newest first, as Data-table rows', async () => {
    const out = await call({ op: 'list', collection: 'waitlist' })
    expect(out.total).toBe(3)
    expect(out.rows.map((r: Row) => r.id)).toEqual(['k3', 'k2', 'k1'])
    expect(out.rows[1]).toEqual({ id: 'k2', data: { email: 'b@x.io', plan: 'free' }, created_by: 'bob', created_at: '2026-11-02T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' })
    const read = db.selects.find((s) => s.table === 'widget_api_records')!
    expect(read.filters).toEqual(expect.arrayContaining([['lineage_id', 'lin-1'], ['collection', 'waitlist']]))
  })

  it('pages, sorts by a data field and filters on one', async () => {
    const page = await call({ op: 'list', collection: 'waitlist', page: 1, pageSize: 2 })
    expect(page.rows.map((r: Row) => r.id)).toEqual(['k1'])
    expect(page.total).toBe(3)

    const sorted = await call({ op: 'list', collection: 'waitlist', sort: { field: 'email', dir: 'asc' } })
    expect(sorted.rows.map((r: Row) => r.id)).toEqual(['k1', 'k2', 'k3'])
    expect(db.selects.at(-1)!.order).toBe('data->>email')

    const filtered = await call({ op: 'list', collection: 'waitlist', where: { field: 'plan', value: 'pro' } })
    expect(filtered.rows.map((r: Row) => r.id).sort()).toEqual(['k1', 'k3'])

    const byKey = await call({ op: 'list', collection: 'waitlist', where: { field: 'id', value: 'k2' } })
    expect(byKey.rows.map((r: Row) => r.id)).toEqual(['k2'])
  })

  it('caps the page size', async () => {
    await call({ op: 'list', collection: 'waitlist', pageSize: 50_000 })
    const [from, to] = db.selects.at(-1)!.range!
    expect(to - from + 1).toBe(1000)
  })

  it('refuses a field that is neither a column nor a plain identifier — it is interpolated into data->>field', async () => {
    expect(await refusal({ op: 'list', collection: 'waitlist', where: { field: 'a,b);drop', value: 'x' } })).toBe(400)
    // An unusable sort field falls back to updated_at rather than reaching the query.
    await call({ op: 'list', collection: 'waitlist', sort: { field: 'x->>y', dir: 'asc' } })
    expect(db.selects.at(-1)!.order).toBe('updated_at')
  })

  it('a created_by filter that is not an id answers empty instead of a Postgres cast error', async () => {
    expect(await call({ op: 'list', collection: 'waitlist', where: { field: 'created_by', value: 'bob' } })).toEqual({ rows: [], total: 0 })
  })
})

describe('put / delete', () => {
  it('edits through the executor\'s RPC as the owner, with provenance keys stripped', async () => {
    expect(await call({ op: 'put', collection: 'waitlist', key: 'k2', data: { email: 'fixed@x.io', _by: 'alice', _at: 1, _key: 'zz' } })).toEqual({ ok: true })
    expect(db.rpc).toEqual([{ fn: 'widget_api_record_put', args: expect.objectContaining({
      p_lineage: 'lin-1', p_collection: 'waitlist', p_key: 'k2', p_data: { email: 'fixed@x.io' }, p_by: 'alice'
    }) }])
  })

  it('a full widget is an answer, a record someone else owns is a 403', async () => {
    db.rpcAnswer = { data: null, error: { code: '53100' } }
    expect(await call({ op: 'put', collection: 'waitlist', key: 'new', data: {} })).toEqual({ ok: false, error: 'full' })
    db.rpcAnswer = { data: null, error: { code: '42501' } }
    expect(await refusal({ op: 'put', collection: 'waitlist', key: 'k2', data: {} })).toBe(403)
  })

  it('refuses a record that is not an object, or too large', async () => {
    expect(await refusal({ op: 'put', collection: 'waitlist', key: 'k1', data: [1, 2] })).toBe(400)
    expect(await refusal({ op: 'put', collection: 'waitlist', key: 'k1', data: { blob: 'x'.repeat(17 * 1024) } })).toBe(413)
    expect(db.rpc).toHaveLength(0)
  })

  it('deletes through the RPC that releases the quota', async () => {
    expect(await call({ op: 'delete', collection: 'waitlist', key: 'k1' })).toEqual({ ok: true })
    expect(db.rpc).toEqual([{ fn: 'widget_api_record_delete', args: { p_lineage: 'lin-1', p_collection: 'waitlist', p_key: 'k1' } }])
  })
})
