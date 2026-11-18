// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  commitMobileWidgetState,
  parseMobileWidgetMutation,
  parseMobileWidgetWriteMutation,
  runMobileWidgetStoreMethod
} from '~~/server/utils/mobileWidgetPersistence'
import { readWidgetEmbed } from '~~/server/utils/widgetEmbed'

type Row = { user_id: string, collection: string, doc_id: string, data: unknown, deleted: boolean, updated_at: string, origin?: string | null }
const USER = 'owner-one'
const WIDGET = 'widget_123'
const REVISION = '2026-11-16T12:00:00.000001+00:00'
const READ_AT = new Date().toISOString()
const head = (over: Partial<Row> = {}): Row => ({ user_id: USER, collection: 'widget', doc_id: WIDGET, data: { activeVersionId: 'v1', versions: [{ id: 'v1', code: 'render()', createdAt: 1 }] }, deleted: false, updated_at: REVISION, ...over })
const stateRow = (state: Record<string, unknown>, over: Partial<Row> = {}): Row => ({ ...head(), collection: 'state', data: { widgetId: WIDGET, state }, ...over })
const storeRow = (key: string, value: unknown, over: Partial<Row> = {}): Row => ({ ...head(), collection: 'widget-data', doc_id: `${WIDGET}:${key}`, data: { widgetId: WIDGET, key, value, updatedAt: 1 }, ...over })
const mutation = (operationId = 'operation-one', expectedRevision: string | null = null) => ({ operationId, expectedRevision, ...(expectedRevision === null ? { expectedAbsentAt: READ_AT } : {}) })

function likeRegex(pattern: string) {
  let result = '^'
  const quote = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    if (char === '\\' && i + 1 < pattern.length) result += quote(pattern[++i]!)
    else result += char === '%' ? '.*' : char === '_' ? '.' : quote(char)
  }
  return new RegExp(result + '$')
}

/** A PostgREST fake that applies conditional writes atomically, including a
 *  race between the caller's read and UPDATE/INSERT. */
function database(initial: Row[], opts: { failRead?: (collection: string | undefined, after: string | null) => boolean, beforeWrite?: (rows: Row[]) => void } = {}) {
  const rows = structuredClone(initial)
  const calls: Array<{ filters: Record<string, unknown>, kind: string }> = []
  let writes = 0
  let sequence = 1
  const db = {
    from(table: string) {
      if (table !== 'user_docs') throw new Error('Unexpected table')
      const filters: Record<string, unknown> = {}
      let pattern: RegExp | null = null
      let after: string | null = null
      let limit = Infinity
      let kind = 'read'
      let payload: Partial<Row> = {}
      const matching = () => rows.filter(row => Object.entries(filters).every(([key, value]) => row[key as keyof Row] === value))
        .filter(row => !pattern || pattern.test(row.doc_id)).filter(row => after === null || row.doc_id > after)
        .sort((a, b) => a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0).slice(0, limit)
      const result = (single: boolean) => {
        calls.push({ filters: { ...filters }, kind })
        if (kind === 'read') {
          if (opts.failRead?.(filters.collection as string | undefined, after)) return { data: null, error: { code: 'unavailable', message: 'offline' } }
          const found = matching()
          return { data: structuredClone(single ? found[0] ?? null : found), error: null }
        }
        opts.beforeWrite?.(rows)
        const revision = `2026-11-16T12:01:00.${String(sequence++).padStart(6, '0')}+00:00`
        if (kind === 'insert') {
          if (rows.some(row => row.user_id === payload.user_id && row.collection === payload.collection && row.doc_id === payload.doc_id)) return { data: null, error: { code: '23505', message: 'duplicate' } }
          const row = { ...structuredClone(payload), updated_at: revision } as Row
          rows.push(row)
          writes++
          return { data: single ? row : [row], error: null }
        }
        const found = matching()
        for (const row of found) { Object.assign(row, structuredClone(payload), { updated_at: revision }); writes++ }
        return { data: single ? found[0] ?? null : found, error: null }
      }
      const query = {
        select() { return query },
        eq(key: string, value: unknown) { filters[key] = value; return query },
        like(_key: string, value: string) { pattern = likeRegex(value); return query },
        order() { return query },
        limit(value: number) { limit = value; return query },
        gt(_key: string, value: string) { after = value; return query },
        insert(value: Partial<Row>) { kind = 'insert'; payload = value; return query },
        update(value: Partial<Row>) { kind = 'update'; payload = value; return query },
        maybeSingle: async () => result(true),
        then(resolve: (value: unknown) => void, reject?: (reason: unknown) => void) { return Promise.resolve(result(false)).then(resolve, reject) }
      }
      return query
    },
    /** user_docs_by_prefix: one widget's child rows in byte order, a page at a time. */
    async rpc(name: string, args: { p_user: string, p_collection: string, p_prefix: string, p_after?: string, p_limit?: number, p_live_only?: boolean }) {
      if (name !== 'user_docs_by_prefix') throw new Error('Unexpected rpc')
      calls.push({ filters: { user_id: args.p_user, collection: args.p_collection, prefix: args.p_prefix }, kind: 'read' })
      if (opts.failRead?.(args.p_collection, args.p_after ?? null)) return { data: null, error: { code: 'unavailable', message: 'offline' } }
      const found = rows.filter(row => row.user_id === args.p_user && row.collection === args.p_collection && row.doc_id.startsWith(args.p_prefix))
        .filter(row => args.p_after === undefined || row.doc_id > args.p_after).filter(row => !args.p_live_only || !row.deleted)
        .sort((a, b) => a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : 0).slice(0, Math.min(args.p_limit ?? 1000, 1000))
      return { data: structuredClone(found), error: null }
    }
  }
  return { db: db as never, rows, calls, get writes() { return writes } }
}

describe('mobile widget mutation metadata', () => {
  it('requires an explicit known-absence revision and a stable bounded operation id', () => {
    expect(parseMobileWidgetMutation(mutation())).toEqual(mutation())
    expect(parseMobileWidgetMutation(mutation('operation-two', REVISION))).toEqual(mutation('operation-two', REVISION))
    expect(parseMobileWidgetMutation({ operationId: 'legacy-operation', expectedRevision: null })).toEqual({ operationId: 'legacy-operation', expectedRevision: null })
    for (const input of [{ operationId: 'operation-one' }, { expectedRevision: null }, { ...mutation(), operationId: '' }, { ...mutation(), expectedRevision: 'today' }]) {
      expect(() => parseMobileWidgetMutation(input)).toThrow()
    }
    for (const expectedAbsentAt of [true, 'today', 'x'.repeat(101)]) expect(() => parseMobileWidgetMutation({ ...mutation(), expectedAbsentAt })).toThrow()
    expect(() => parseMobileWidgetMutation({ ...mutation('operation-two', REVISION), expectedAbsentAt: READ_AT })).toThrow()
  })

  it('recognizes only bodies with every modern mutation field absent as legacy', () => {
    expect(parseMobileWidgetWriteMutation({ state: {} })).toBeNull()
    expect(parseMobileWidgetWriteMutation({ method: 'put', key: 'task', value: 1 })).toBeNull()
    expect(parseMobileWidgetWriteMutation(mutation())).toEqual(mutation())
    for (const input of [undefined, null, [], { operationId: undefined }, { expectedRevision: undefined }, { expectedAbsentAt: undefined }]) {
      expect(() => parseMobileWidgetWriteMutation(input)).toThrow()
    }
  })
})

describe('already-open legacy mobile hosts', () => {
  it('saves first and subsequent arbitrary state snapshots through fresh server revisions', async () => {
    const fake = database([head()])
    const first = await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'first', progress: { completed: 2 } }, null)
    const next = await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'edited', tasks: ['keep'] }, null)
    expect(first.operationId).toMatch(/^legacy-/)
    expect(next.operationId).not.toBe(first.operationId)
    expect(fake.rows.find(row => row.collection === 'state')?.data).toEqual({ widgetId: WIDGET, state: { draft: 'edited', tasks: ['keep'] } })
    expect(fake.calls.find(call => call.kind === 'update')?.filters).toMatchObject({ user_id: USER, updated_at: first.revision })
    expect(fake.writes).toBe(2)
    // A real legacy write can change the baseline, but never weakens a modern
    // host's stale-write detection or idempotence contract.
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'stale' }, mutation('modern-stale', first.revision))).rejects.toMatchObject({ statusCode: 409 })
    expect(fake.writes).toBe(2)
  })

  it('preserves arbitrary store values and legacy delete/recreate behavior through tombstone revisions', async () => {
    const fake = database([head(), storeRow('other', 'untouched')])
    await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'tasks', [{ id: 'one', done: false }], null)
    const removed = await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'delete', 'tasks', undefined, null)
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'get', 'tasks')).toEqual({ result: null, revision: removed.revision })
    const restored = await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'tasks', { done: true }, null)
    expect(fake.calls.filter(call => call.kind === 'update').at(-1)?.filters.updated_at).toBe(removed.revision)
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'get', 'tasks')).toEqual({ result: { done: true }, revision: restored.revision })
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'get', 'other')).toEqual({ result: 'untouched', revision: REVISION })
    expect(fake.writes).toBe(3)
  })

  it.each(['insert', 'update'])('re-reads a racing %s before retrying its original last-write-wins request', async kind => {
    let raced = false
    const fake = database(kind === 'insert' ? [head()] : [head(), stateRow({ count: 0 })], { beforeWrite: rows => {
      if (raced) return
      raced = true
      const winning = stateRow({ count: 1 }, { updated_at: '2026-11-16T12:00:01.000001+00:00' })
      if (kind === 'insert') rows.push(winning)
      else Object.assign(rows.find(row => row.collection === 'state')!, winning)
    } })
    const result = await commitMobileWidgetState(fake.db, USER, WIDGET, { count: 2 }, null)
    expect(result).toMatchObject({ ok: true, state: { count: 2 } })
    expect(fake.calls.filter(call => call.kind !== 'read')).toHaveLength(2)
    expect(fake.rows.find(row => row.collection === 'state')?.data).toEqual({ widgetId: WIDGET, state: { count: 2 } })
    expect(fake.writes).toBe(1)
  })

  it('stops after three racing CAS attempts without taking an unconditional write', async () => {
    let races = 0
    const fake = database([head(), stateRow({ count: 0 })], { beforeWrite: rows => {
      Object.assign(rows.find(row => row.collection === 'state')!, { updated_at: `2026-11-16T12:00:0${++races}.000001+00:00`, data: { widgetId: WIDGET, state: { count: races } } })
    } })
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { count: 100 }, null)).rejects.toMatchObject({ statusCode: 409 })
    expect(races).toBe(3)
    expect(fake.writes).toBe(0)
    expect(fake.calls.filter(call => call.kind === 'update').every(call => typeof call.filters.updated_at === 'string')).toBe(true)
  })

  it.each([{ rows: [] }, { rows: [head({ user_id: 'foreign' })] }, { rows: [head({ deleted: true, data: null })] }])('retains live owner-head authorization for legacy requests %#', async ({ rows }) => {
    const fake = database(rows)
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, {}, null)).rejects.toMatchObject({ statusCode: 404 })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'task', 1, null)).rejects.toMatchObject({ statusCode: 404 })
    expect(fake.writes).toBe(0)
    expect(fake.calls.every(call => call.filters.user_id === USER && call.filters.collection === 'widget')).toBe(true)
  })

  it.each(['state', 'widget-data'])('propagates a failed %s baseline read without defaulting or retrying', async collection => {
    const fake = database([head()], { failRead: value => value === collection })
    const result = collection === 'state'
      ? commitMobileWidgetState(fake.db, USER, WIDGET, {}, null)
      : runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'task', 1, null)
    await expect(result).rejects.toMatchObject({ statusCode: 503 })
    expect(fake.calls.filter(call => call.filters.collection === collection)).toHaveLength(1)
    expect(fake.writes).toBe(0)
  })

  it('retains JSON and key limits for legacy requests', async () => {
    const fake = database([head()])
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, [], null)).rejects.toMatchObject({ statusCode: 400 })
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { text: 'x'.repeat(128_000) }, null)).rejects.toMatchObject({ statusCode: 400 })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', '', 1, null)).rejects.toMatchObject({ statusCode: 400 })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'task', 'x'.repeat(64_001), null)).rejects.toMatchObject({ statusCode: 400 })
    expect(fake.writes).toBe(0)
  })
})

describe('personal mobile state CAS', () => {
  it.each(['missing', 'expired', 'future'])('holds %s absence proof for review after a possible tombstone purge', async kind => {
    const fake = database([head()])
    const proof = kind === 'missing' ? undefined : new Date(Date.now() + (kind === 'future' ? 120_000 : -8 * 24 * 60 * 60 * 1000)).toISOString()
    const error = await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'kept locally' }, { operationId: 'old-absent-operation', expectedRevision: null, ...(proof ? { expectedAbsentAt: proof } : {}) }).catch(error => error)
    expect(error).toMatchObject({ statusCode: 409, data: { code: 'widget_data_conflict', document: { revision: null, deleted: true, value: null, observedAt: expect.any(String) } } })
    expect(fake.writes).toBe(0)
    // A new operation is authorized only by an explicit choice using this
    // particular document's fresh server observation.
    const observedAt = (error as { data: { document: { observedAt: string } } }).data.document.observedAt
    const reviewed = await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'kept locally' }, { operationId: 'reviewed-operation', expectedRevision: null, expectedAbsentAt: observedAt })
    expect(reviewed).toMatchObject({ ok: true, state: { draft: 'kept locally' } })
    expect(fake.writes).toBe(1)
  })

  it('acknowledges the original committed receipt after its absence proof expires', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-16T12:00:00Z'))
      const original = { operationId: 'long-offline-retry', expectedRevision: null, expectedAbsentAt: new Date().toISOString() }
      const fake = database([head()])
      const first = await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'committed' }, original)
      vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
      expect(await commitMobileWidgetState(fake.db, USER, WIDGET, { draft: 'committed' }, original)).toEqual(first)
      expect(fake.writes).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it('retries a lost acknowledgement once without rewriting or changing its revision', async () => {
    const fake = database([head()])
    const state = { alarms: [{ id: 'a', at: 123 }], draft: 'text', custom: { any: true } }
    const first = await commitMobileWidgetState(fake.db, USER, WIDGET, state, mutation())
    const retry = await commitMobileWidgetState(fake.db, USER, WIDGET, { custom: { any: true }, draft: 'text', alarms: [{ at: 123, id: 'a' }] }, mutation())
    expect(retry).toEqual(first)
    expect(first).toMatchObject({ ok: true, state, operationId: 'operation-one', revision: expect.any(String) })
    expect(fake.writes).toBe(1)
    expect(fake.rows.find(row => row.collection === 'state')?.data).toEqual({ widgetId: WIDGET, state })
  })

  it('does not replace newer state with an offline snapshot and returns the authoritative document', async () => {
    const fake = database([head(), stateRow({ tasks: ['newer'] })])
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { tasks: [] }, mutation())).rejects.toMatchObject({
      statusCode: 409, data: { code: 'widget_data_conflict', operationId: 'operation-one', document: { revision: REVISION, deleted: false, value: { tasks: ['newer'] } } }
    })
    expect(fake.writes).toBe(0)
  })

  it('detects a race after its read rather than overwriting the winning write', async () => {
    let raced = false
    const fake = database([head(), stateRow({ count: 1 })], { beforeWrite: rows => {
      if (raced) return
      raced = true
      Object.assign(rows.find(row => row.collection === 'state')!, { updated_at: '2026-11-16T12:00:01.000001+00:00', data: { widgetId: WIDGET, state: { count: 2 } } })
    } })
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { count: 3 }, mutation('operation-race', REVISION))).rejects.toMatchObject({ statusCode: 409, data: { document: { value: { count: 2 } } } })
    expect(fake.writes).toBe(0)
  })

  it('acknowledges concurrent retries of the same first insert with one committed row', async () => {
    const fake = database([head()])
    const results = await Promise.all([1, 2].map(() => commitMobileWidgetState(fake.db, USER, WIDGET, { entries: [] }, mutation())))
    expect(results[0]).toEqual(results[1])
    expect(fake.writes).toBe(1)
  })

  it('does not let an operation id be reused for different state', async () => {
    const fake = database([head()])
    const first = await commitMobileWidgetState(fake.db, USER, WIDGET, { task: 'keep' }, mutation())
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { task: 'overwrite' }, mutation('operation-one', first.revision))).rejects.toMatchObject({ statusCode: 409 })
    expect(fake.writes).toBe(1)
  })

  it.each([{ rows: [] }, { rows: [head({ user_id: 'someone-else' })] }, { rows: [head({ deleted: true, data: null })] }])('refuses an absent, foreign or removed widget head %#', async ({ rows }) => {
    const fake = database(rows)
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, {}, mutation())).rejects.toMatchObject({ statusCode: 404 })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'key', {}, mutation())).rejects.toMatchObject({ statusCode: 404 })
    expect(fake.writes).toBe(0)
    expect(fake.calls.every(call => call.filters.user_id === USER)).toBe(true)
  })

  it('rejects malformed or oversized values without taking a write', async () => {
    const fake = database([head()])
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, [], mutation())).rejects.toMatchObject({ statusCode: 400 })
    await expect(commitMobileWidgetState(fake.db, USER, WIDGET, { text: 'x'.repeat(128_000) }, mutation())).rejects.toMatchObject({ statusCode: 400 })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'key', 'x'.repeat(64_001), mutation())).rejects.toMatchObject({ statusCode: 400 })
    expect(fake.writes).toBe(0)
  })
})

describe('personal mobile store CAS', () => {
  it('persists arbitrary keys and values, acknowledges deletes once and cannot resurrect a stale put', async () => {
    const fake = database([head()])
    const put = await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'tasks', [{ id: 'one', done: false }], mutation())
    const remove = mutation('operation-delete', put.revision!)
    const deleted = await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'delete', 'tasks', undefined, remove)
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'delete', 'tasks', undefined, remove)).toEqual(deleted)
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'get', 'tasks')).toEqual({ result: null, revision: deleted.revision })
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'list')).toEqual({ result: [], storeRevisions: { tasks: deleted.revision } })
    await expect(runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'tasks', [], mutation())).rejects.toMatchObject({ statusCode: 409, data: { document: { deleted: true, revision: deleted.revision, value: null } } })
    expect(fake.writes).toBe(2)
  })

  it('uses per-key revisions so an unrelated key does not conflict', async () => {
    const fake = database([head(), storeRow('other', 'untouched')])
    const put = await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'put', 'new-key', { any: ['JSON'] }, mutation())
    expect(put.result).toBe(true)
    expect(await runMobileWidgetStoreMethod(fake.db, USER, WIDGET, 'get', 'other')).toEqual({ result: 'untouched', revision: REVISION })
    expect(fake.writes).toBe(1)
  })
})

describe('complete mobile hydration', () => {
  it('distinguishes successful absence from failure, including tombstone revisions', async () => {
    const fake = database([head(), storeRow('removed', null, { data: null, deleted: true })])
    const embed = await readWidgetEmbed(fake.db, USER, WIDGET)
    expect(embed).toMatchObject({ persistenceLoaded: true, readAt: expect.any(String), state: {}, stateRevision: null, storeItems: [], storeRevisions: { removed: REVISION } })
  })

  it.each(['state', 'widget-data'])('does not turn a %s read failure into empty defaults', async collection => {
    const fake = database([head()], { failRead: current => current === collection })
    await expect(readWidgetEmbed(fake.db, USER, WIDGET)).rejects.toMatchObject({ statusCode: expect.any(Number) })
  })

  it('does not discard a malformed existing state document as empty', async () => {
    const fake = database([head(), stateRow({}, { data: { widgetId: WIDGET, state: null } })])
    await expect(readWidgetEmbed(fake.db, USER, WIDGET)).rejects.toMatchObject({ statusCode: 503 })
  })

  it('loads every page and escapes widget-id wildcards without leaking a sibling widget', async () => {
    const items = Array.from({ length: 1001 }, (_, i) => storeRow(String(i).padStart(4, '0'), { index: i }))
    const foreign = storeRow('foreign', 'must not load', { doc_id: 'widgetA123:foreign', data: { widgetId: 'widgetA123', key: 'foreign', value: 'must not load' } })
    const fake = database([head(), ...items, foreign])
    const embed = await readWidgetEmbed(fake.db, USER, WIDGET)
    expect(embed?.storeItems).toHaveLength(1001)
    expect(Object.keys(embed!.storeRevisions)).toHaveLength(1001)
    expect(embed?.storeItems.some(item => item.key === 'foreign')).toBe(false)
  })

  it('rejects the whole snapshot when a later store page fails', async () => {
    const fake = database([head(), ...Array.from({ length: 1001 }, (_, i) => storeRow(String(i).padStart(4, '0'), i))], { failRead: (collection, after) => collection === 'widget-data' && after !== null })
    await expect(readWidgetEmbed(fake.db, USER, WIDGET)).rejects.toMatchObject({ statusCode: 503 })
  })
})
