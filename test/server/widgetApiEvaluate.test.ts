// @vitest-environment node
//
// The pure evaluator behind widget API endpoints. What is tested here is mostly
// the REFUSALS and the near-misses, because this module's failure mode is not a
// crash — it is a plausible wrong answer served to a stranger who cannot see the
// spec that produced it.
//
// The three properties worth breaking:
//   * a missing value is an error, never a default (no confident zeroes);
//   * a ref addresses data and cannot walk into a prototype;
//   * comparisons never silently coerce their way into a different meaning.

import { describe, it, expect } from 'vitest'
import {
  resolveValue,
  runPipeline,
  matchesPredicates,
  serializeResponse,
  ApiEvalError,
  type ApiRequestContext
} from '~~/server/utils/widgetApi/evaluate'
import { MAX_RESPONSE_BYTES, type ApiTransform } from '~/widgets/apiSpec'

const NOW = 1_700_000_000_000

function ctx(over: Partial<ApiRequestContext> = {}): ApiRequestContext {
  return {
    input: { symbol: 'EUR_USD', limit: 10, live: true },
    steps: {},
    caller: { id: 'u1', username: 'alice', isOwner: false },
    now: NOW,
    ...over
  }
}

const ROWS = [
  { time: 3, close: 30, tag: 'c' },
  { time: 1, close: 10, tag: 'a' },
  { time: 2, close: 20, tag: 'b' }
]

function pipe(pipeline: ApiTransform[], value: unknown = ROWS, c = ctx()): unknown {
  return runPipeline(value, pipeline, c)
}

// ── refs ─────────────────────────────────────────────────────────────────────

describe('resolveValue', () => {
  it('reads each root', () => {
    expect(resolveValue({ $ref: 'input.symbol' }, ctx())).toBe('EUR_USD')
    expect(resolveValue({ $ref: 'caller.username' }, ctx())).toBe('alice')
    expect(resolveValue({ $ref: 'caller.isOwner' }, ctx())).toBe(false)
    expect(resolveValue({ $ref: 'now' }, ctx())).toBe(NOW)
  })

  it('walks into a step output, including array indices', () => {
    const c = ctx({ steps: { candles: { rows: [{ close: 1.5 }] } } })
    expect(resolveValue({ $ref: 'steps.candles.rows.0.close' }, c)).toBe(1.5)
  })

  it('THROWS on a path that addresses nothing — never returns a default', () => {
    expect(() => resolveValue({ $ref: 'input.missing' }, ctx())).toThrow(ApiEvalError)
    expect(() => resolveValue({ $ref: 'steps.ghost.x' }, ctx())).toThrow(/is not set/)
  })

  it('distinguishes a stored null from an absent path', () => {
    const c = ctx({ steps: { a: { value: null } } })
    expect(resolveValue({ $ref: 'steps.a.value' }, c)).toBeNull()
    expect(() => resolveValue({ $ref: 'steps.a.other' }, c)).toThrow()
  })

  it('cannot walk into a prototype', () => {
    const c = ctx({ steps: { a: { x: 1 } } })
    for (const path of ['steps.a.constructor', 'steps.a.__proto__', 'steps.a.toString']) {
      expect(() => resolveValue({ $ref: path }, c)).toThrow(/is not set|not a valid/)
    }
  })

  it('does not expose array length as a property', () => {
    const c = ctx({ steps: { a: [1, 2, 3] } })
    expect(() => resolveValue({ $ref: 'steps.a.length' }, c)).toThrow()
    expect(resolveValue({ $ref: 'steps.a.1' }, c)).toBe(2)
  })

  it('refuses an out-of-range or negative index rather than yielding undefined', () => {
    const c = ctx({ steps: { a: [1] } })
    expect(() => resolveValue({ $ref: 'steps.a.5' }, c)).toThrow()
  })

  it('resolves refs nested inside object and array literals', () => {
    const out = resolveValue(
      { pair: { $ref: 'input.symbol' }, tags: ['x', { $ref: 'caller.username' }] },
      ctx()
    )
    expect(out).toEqual({ pair: 'EUR_USD', tags: ['x', 'alice'] })
  })

  it('passes literals through untouched', () => {
    expect(resolveValue('plain', ctx())).toBe('plain')
    expect(resolveValue(7, ctx())).toBe(7)
    expect(resolveValue(null, ctx())).toBeNull()
    expect(resolveValue(undefined, ctx())).toBeUndefined()
  })

  it('refuses a malformed ref', () => {
    expect(() => resolveValue({ $ref: 'process.env.SECRET' } as never, ctx())).toThrow(/not a valid reference/)
  })
})

// ── predicates ───────────────────────────────────────────────────────────────

describe('matchesPredicates', () => {
  const row = { n: 10, s: 'hello', list: ['a', 'b'], nil: null }

  it('with no predicates, everything matches', () => {
    expect(matchesPredicates(row, undefined, ctx())).toBe(true)
    expect(matchesPredicates(row, [], ctx())).toBe(true)
  })

  it('ANDs its predicates', () => {
    expect(matchesPredicates(row, [
      { field: 'n', op: 'gte', value: 10 },
      { field: 's', op: 'eq', value: 'hello' }
    ], ctx())).toBe(true)
    expect(matchesPredicates(row, [
      { field: 'n', op: 'gte', value: 10 },
      { field: 's', op: 'eq', value: 'nope' }
    ], ctx())).toBe(false)
  })

  it('compares numbers numerically, not lexicographically', () => {
    // The bug this prevents: '10' < '9' is true in JavaScript.
    expect(matchesPredicates({ n: 10 }, [{ field: 'n', op: 'gt', value: 9 }], ctx())).toBe(true)
    expect(matchesPredicates({ n: 10 }, [{ field: 'n', op: 'lt', value: 9 }], ctx())).toBe(false)
  })

  it('refuses to order a mixed pair rather than coercing it', () => {
    expect(matchesPredicates({ n: 10 }, [{ field: 'n', op: 'gt', value: 'abc' }], ctx())).toBe(false)
    expect(matchesPredicates({ s: 'abc' }, [{ field: 's', op: 'lt', value: 5 }], ctx())).toBe(false)
  })

  it('treats a number and its string spelling as equal, matching URL params', () => {
    expect(matchesPredicates({ n: 10 }, [{ field: 'n', op: 'eq', value: '10' }], ctx())).toBe(true)
  })

  it('never claims two objects are equal', () => {
    expect(matchesPredicates({ o: { a: 1 } }, [{ field: 'o', op: 'eq', value: { a: 1 } }], ctx())).toBe(false)
  })

  it('handles in / contains / exists', () => {
    expect(matchesPredicates(row, [{ field: 's', op: 'in', value: ['hello', 'x'] }], ctx())).toBe(true)
    expect(matchesPredicates(row, [{ field: 'list', op: 'contains', value: 'b' }], ctx())).toBe(true)
    expect(matchesPredicates(row, [{ field: 's', op: 'contains', value: 'ell' }], ctx())).toBe(true)
    expect(matchesPredicates(row, [{ field: 'n', op: 'exists' }], ctx())).toBe(true)
    expect(matchesPredicates(row, [{ field: 'nil', op: 'exists' }], ctx())).toBe(false)
    expect(matchesPredicates(row, [{ field: 'gone', op: 'exists' }], ctx())).toBe(false)
  })

  it('reads its comparison value through a ref', () => {
    expect(matchesPredicates({ sym: 'EUR_USD' }, [
      { field: 'sym', op: 'eq', value: { $ref: 'input.symbol' } }
    ], ctx())).toBe(true)
  })

  it('does not match a field on a non-object row', () => {
    expect(matchesPredicates(5, [{ field: 'n', op: 'exists' }], ctx())).toBe(false)
  })
})

// ── pipeline ─────────────────────────────────────────────────────────────────

describe('runPipeline', () => {
  it('picks, keeping only present fields', () => {
    expect(pipe([{ op: 'pick', fields: ['time', 'nope'] }])).toEqual([
      { time: 3 }, { time: 1 }, { time: 2 }
    ])
  })

  it('renames without dropping the rest of the row', () => {
    expect(pipe([{ op: 'rename', from: 'close', to: 'price' }], [{ close: 1, x: 2 }]))
      .toEqual([{ price: 1, x: 2 }])
  })

  it('sorts ascending and descending, without mutating the input', () => {
    const input = [...ROWS]
    expect(pipe([{ op: 'sort', by: 'time' }], input)).toEqual([
      { time: 1, close: 10, tag: 'a' },
      { time: 2, close: 20, tag: 'b' },
      { time: 3, close: 30, tag: 'c' }
    ])
    expect(input[0]).toEqual({ time: 3, close: 30, tag: 'c' })
    expect((pipe([{ op: 'sort', by: 'time', dir: 'desc' }]) as { time: number }[])[0]!.time).toBe(3)
  })

  it('sorts absent values last in BOTH directions', () => {
    const rows = [{ n: 2 }, {}, { n: 1 }]
    expect(pipe([{ op: 'sort', by: 'n' }], rows)).toEqual([{ n: 1 }, { n: 2 }, {}])
    expect(pipe([{ op: 'sort', by: 'n', dir: 'desc' }], rows)).toEqual([{ n: 2 }, { n: 1 }, {}])
  })

  it('filters, limits and slices', () => {
    expect(pipe([{ op: 'filter', where: [{ field: 'close', op: 'gte', value: 20 }] }])).toHaveLength(2)
    expect(pipe([{ op: 'limit', count: 2 }])).toHaveLength(2)
    expect(pipe([{ op: 'slice', start: 1, end: 2 }])).toHaveLength(1)
  })

  it('first/last return null on an empty list rather than undefined', () => {
    expect(pipe([{ op: 'first' }], [])).toBeNull()
    expect(pipe([{ op: 'last' }], [])).toBeNull()
  })

  it('aggregates', () => {
    expect(pipe([{ op: 'count' }])).toBe(3)
    expect(pipe([{ op: 'sum', field: 'close' }])).toBe(60)
    expect(pipe([{ op: 'avg', field: 'close' }])).toBe(20)
    expect(pipe([{ op: 'min', field: 'close' }])).toBe(10)
    expect(pipe([{ op: 'max', field: 'close' }])).toBe(30)
  })

  it('an average of nothing is null, not zero', () => {
    // A zero here would be plotted as a real price.
    expect(pipe([{ op: 'avg', field: 'close' }], [])).toBeNull()
    expect(pipe([{ op: 'min', field: 'close' }], [])).toBeNull()
    // sum is the exception: the sum of no numbers really is 0.
    expect(pipe([{ op: 'sum', field: 'close' }], [])).toBe(0)
  })

  it('refuses to aggregate a field that is not a number', () => {
    expect(() => pipe([{ op: 'sum', field: 'tag' }])).toThrow(/is not a number/)
  })

  it('skips absent values when aggregating, rather than treating them as zero', () => {
    expect(pipe([{ op: 'avg', field: 'n' }], [{ n: 10 }, {}, { n: 20 }])).toBe(15)
  })

  it('computes a field from a ref, resolved once', () => {
    expect(pipe([{ op: 'compute', field: 'by', value: { $ref: 'caller.username' } }], [{ a: 1 }]))
      .toEqual([{ a: 1, by: 'alice' }])
  })

  it('uniques by field and by whole row', () => {
    expect(pipe([{ op: 'unique', field: 'tag' }], [{ tag: 'a' }, { tag: 'a' }, { tag: 'b' }])).toHaveLength(2)
    expect(pipe([{ op: 'unique' }], [1, 1, 2] as never)).toEqual([1, 2])
  })

  it('flattens one level and wraps', () => {
    expect(pipe([{ op: 'flatten' }], [[1, 2], [3]] as never)).toEqual([1, 2, 3])
    expect(pipe([{ op: 'wrap', field: 'rows' }], [1] as never)).toEqual({ rows: [1] })
  })

  it('concatenates scalars with a separator and refuses objects', () => {
    expect(runPipeline(null, [
      { op: 'concat', parts: [{ $ref: 'input.symbol' }, 'H1'], separator: ':' }
    ], ctx())).toBe('EUR_USD:H1')
    expect(() => runPipeline(null, [
      { op: 'concat', parts: [{ $ref: 'steps.o' }] }
    ], ctx({ steps: { o: { a: 1 } } }))).toThrow(/must be scalars/)
  })

  it('treats a lone object as a one-row table', () => {
    expect(pipe([{ op: 'pick', fields: ['a'] }], { a: 1, b: 2 })).toEqual([{ a: 1 }])
  })

  it('refuses a list op on a scalar rather than coercing to empty', () => {
    // The failure this prevents: returning [] and rendering as "no data".
    expect(() => pipe([{ op: 'filter', where: [] }], 5)).toThrow(/expected a list/)
    expect(() => pipe([{ op: 'count' }], null)).toThrow(/expected a list/)
  })

  it('refuses an op it does not know', () => {
    expect(() => pipe([{ op: 'exec' } as never])).toThrow(/unknown transform/)
  })

  it('chains ops left to right', () => {
    expect(pipe([
      { op: 'sort', by: 'time' },
      { op: 'pick', fields: ['close'] },
      { op: 'last' }
    ])).toEqual({ close: 30 })
  })

  it('an empty pipeline is the identity', () => {
    expect(pipe([], ROWS)).toBe(ROWS)
  })
})

// ── response size ────────────────────────────────────────────────────────────

describe('serializeResponse', () => {
  it('serializes and reports byte length', () => {
    const { json, bytes } = serializeResponse({ a: 1 })
    expect(json).toBe('{"a":1}')
    expect(bytes).toBe(7)
  })

  it('measures BYTES, not characters', () => {
    // Four characters, twelve bytes — a cap counted in characters would let a
    // response three times the intended size through.
    expect(serializeResponse('日本語').bytes).toBeGreaterThan('日本語'.length + 2)
  })

  it('serializes undefined as null rather than producing invalid JSON', () => {
    expect(serializeResponse(undefined).json).toBe('null')
  })

  it('refuses a response over the cap', () => {
    const big = 'x'.repeat(MAX_RESPONSE_BYTES + 10)
    expect(() => serializeResponse(big)).toThrow(/more data than it may return/)
    try {
      serializeResponse(big)
    } catch (e) {
      expect((e as ApiEvalError).statusCode).toBe(413)
    }
  })

  it('reports a cycle as an internal fault, not the caller\'s', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    try {
      serializeResponse(cyclic)
      throw new Error('should have thrown')
    } catch (e) {
      expect((e as ApiEvalError).statusCode).toBe(500)
    }
  })
})
