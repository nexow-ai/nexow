// @vitest-environment node
//
// `ctx.store.put`'s value check. It used to stringify, parse and stringify again; it now
// stringifies once. The risk of that kind of change is a value that behaved one way before
// and another now, so the core of this suite runs the OLD implementation (kept here as the
// reference) and the new one over the awkward values and requires the same outcome.

import { describe, it, expect } from 'vitest'
import { storeValueCopy, STORE_VALUE_MAX_CHARS } from '~/widgets/storeValue'

/** The bridge's previous inline logic, verbatim, as the reference. */
function legacy(raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  let value: unknown = null
  try {
    value = raw === undefined ? null : JSON.parse(JSON.stringify(raw))
  } catch {
    return { ok: false, error: 'ctx.store.put: value must be JSON-serializable' }
  }
  if ((JSON.stringify(value)?.length ?? 0) > 64_000) {
    return { ok: false, error: 'ctx.store.put: value too large (64 KB max per key)' }
  }
  return { ok: true, value }
}

function current(raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: storeValueCopy(raw) }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

const circular: Record<string, unknown> = { a: 1 }
circular.self = circular

const cases: [string, unknown][] = [
  ['undefined', undefined],
  ['null', null],
  ['number', 42],
  ['negative zero', -0],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['string', 'héllo ✓'],
  ['empty string', ''],
  ['boolean', false],
  ['array', [1, 'two', null, { three: 3 }]],
  ['nested object', { a: { b: { c: [1, 2, { d: 'e' }] } } }],
  ['object with undefined/function members', { a: 1, b: undefined, c: () => 1 }],
  ['array with undefined/function members', [1, undefined, () => 1]],
  ['Date', new Date(0)],
  ['Map (serializes to {})', new Map([[1, 2]])],
  ['toJSON', { toJSON: () => ({ replaced: true }) }],
  ['bare function', () => 1],
  ['symbol', Symbol('x')],
  ['bigint', BigInt(10)],
  ['circular', circular],
  ['just under the limit', 'x'.repeat(STORE_VALUE_MAX_CHARS - 2)], // + 2 quotes = exactly the max
  ['just over the limit', 'x'.repeat(STORE_VALUE_MAX_CHARS - 1)], // + 2 quotes = max + 1
  ['large array of numbers', Array.from({ length: 20_000 }, (_, i) => i)]
]

describe('storeValueCopy', () => {
  it.each(cases)('behaves exactly like the previous implementation: %s', (_name, raw) => {
    expect(current(raw)).toEqual(legacy(raw))
  })

  it('stores undefined as null', () => {
    expect(storeValueCopy(undefined)).toBeNull()
  })

  it('returns a copy the caller cannot alias', () => {
    const input = { list: [1, 2, 3], nested: { n: 1 } }
    const out = storeValueCopy(input) as typeof input
    expect(out).toEqual(input)
    expect(out).not.toBe(input)
    expect(out.list).not.toBe(input.list)
    input.list.push(4)
    expect(out.list).toEqual([1, 2, 3])
  })

  it('accepts a value of exactly the limit and rejects one character more', () => {
    const atLimit = 'x'.repeat(STORE_VALUE_MAX_CHARS - 2)
    expect(() => storeValueCopy(atLimit)).not.toThrow()
    expect(() => storeValueCopy(atLimit + 'x')).toThrow('value too large (64 KB max per key)')
  })

  it('names the two failures the way the widget has always seen them', () => {
    expect(() => storeValueCopy(() => 1)).toThrow('ctx.store.put: value must be JSON-serializable')
    expect(() => storeValueCopy(circular)).toThrow('ctx.store.put: value must be JSON-serializable')
    expect(() => storeValueCopy('x'.repeat(70_000))).toThrow('ctx.store.put: value too large (64 KB max per key)')
  })

  it('serializes the value once, not twice', () => {
    let calls = 0
    const value = { toJSON: () => { calls += 1; return { v: 1 } } }
    storeValueCopy(value)
    expect(calls).toBe(1)
    // the reference implementation calls toJSON once too, but then re-stringifies the
    // parsed copy, which has no toJSON: the saving is the second full stringify
    let big = 0
    const orig = JSON.stringify
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => { big += 1; return orig(...args) }) as typeof JSON.stringify
    try {
      storeValueCopy({ a: [1, 2, 3] })
    } finally {
      JSON.stringify = orig
    }
    expect(big).toBe(1)
  })
})
