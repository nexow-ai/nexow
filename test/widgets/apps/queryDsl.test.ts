// @vitest-environment node
//
// The one reading of `where` and `sort`. The two sides it replaced each read a different
// spelling and answered the other's with an empty page, so what is pinned here is that
// every documented spelling lands on one form, and that nothing unrunnable reads as a
// filter. test/server/widgetApps/promptContract.test.ts runs these through the real route.

import { describe, it, expect } from 'vitest'
import { parseWhere, sortRowColumn, sortToSqlArg, whereToSqlArg, WHERE_OPS } from '~/widgets/apps/queryDsl'

const arg = (where: Record<string, unknown>) => {
  const r = parseWhere(where)
  if (!r.ok) throw new Error(r.error)
  return whereToSqlArg(r.clauses)
}
const refusal = (where: Record<string, unknown>) => {
  const r = parseWhere(where)
  if (r.ok) throw new Error('expected a refusal')
  return r
}

describe('parseWhere', () => {
  it('reads every supported operator in both spellings', () => {
    for (const op of WHERE_OPS) {
      const value = op === 'in' ? [1] : 1
      expect(arg({ f: { [op]: value } })).toEqual({ f: { op, value } })
      expect(arg({ f: { op, value } })).toEqual({ f: { op, value } })
    }
  })

  it('leaves a value that is no operator shape as a containment match', () => {
    for (const value of ['a', 1, true, null, [1], { venue: 'x' }, {}, { gt: 1, venue: 'x' }, { op: 1, value: 2 }]) {
      expect(arg({ f: value })).toEqual({ f: value })
    }
  })

  it('drops undefined, as JSON would', () => {
    expect(arg({ a: 1, b: undefined })).toEqual({ a: 1 })
  })

  it('names what it refuses, and says which failures are about the operator', () => {
    expect(refusal({ f: { like: 'a%' } })).toMatchObject({ kind: 'operator', error: expect.stringContaining("'like'") })
    expect(refusal({ f: { op: 'like', value: 'a%' } })).toMatchObject({ kind: 'operator', error: expect.stringContaining("'like'") })
    expect(refusal({ f: { $gt: 1 } })).toMatchObject({ kind: 'operator', error: expect.stringContaining("'$gt'") })
    // The SQL is case-sensitive: an upper-case operator would match nothing, silently.
    expect(refusal({ f: { GT: 1 } })).toMatchObject({ kind: 'operator', error: expect.stringContaining("'GT'") })
    expect(refusal({ f: { gt: 1, lt: 2 } })).toMatchObject({ kind: 'operator', error: expect.stringContaining('gt, lt') })
    expect(refusal({ f: { op: 'gt' } })).toMatchObject({ kind: 'operator', error: expect.stringContaining('needs a value') })
    expect(refusal({ f: { in: 'a' } })).toMatchObject({ kind: 'operator', error: expect.stringContaining('array') })
    expect(refusal({ 'a b': 1 })).toMatchObject({ kind: 'shape', error: expect.stringContaining("'a b'") })
    expect(refusal({ f: () => 1 })).toMatchObject({ kind: 'shape', error: expect.stringContaining('JSON') })
  })

  it('refuses a filter on id in every spelling: it is a column, never in the document', () => {
    expect(refusal({ id: 'a' }).kind).toBe('shape')
    expect(refusal({ id: { eq: 'a' } }).kind).toBe('shape')
    expect(refusal({ id: { in: ['a'] } }).kind).toBe('operator')
  })

  it('keeps a __proto__ field as a key', () => {
    expect(Object.keys(arg(JSON.parse('{"__proto__": {"gt": 1}}')))).toEqual(['__proto__'])
  })
})

describe('sort', () => {
  it('maps the row timestamps and id to columns, with the direction kept', () => {
    expect(sortToSqlArg('createdAt')).toBe('created_at')
    expect(sortToSqlArg('-createdAt')).toBe('-created_at')
    expect(sortToSqlArg('updatedAt')).toBe('updated_at')
    expect(sortToSqlArg(' -updatedAt ')).toBe('-updated_at')
    expect(sortToSqlArg('-updated_at')).toBe('-updated_at')
    expect(sortToSqlArg('id')).toBe('id')
    expect(sortRowColumn('createdAt')).toBe('created_at')
  })

  it('passes a document field through and refuses what the SQL would refuse', () => {
    expect(sortToSqlArg('-qty')).toBe('-qty')
    expect(sortRowColumn('qty')).toBeNull()
    expect(sortRowColumn('__proto__')).toBeNull()
    for (const bad of ['', '-', 'a b', 'price.desc,id', "x'); drop"]) expect(sortToSqlArg(bad), bad).toBeNull()
  })
})
