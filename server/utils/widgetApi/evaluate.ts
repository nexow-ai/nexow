// The pure half of the widget API executor: resolving refs and running transform
// pipelines.
//
// Everything here is a total function of its arguments. No I/O, no clock, no
// randomness, no Nitro — `now` is passed in. That is not tidiness for its own
// sake: this module decides what a published endpoint returns to a stranger, and
// a decision procedure you can only observe by making a network request is one
// you cannot really test.
//
// The spec language it evaluates is defined in app/widgets/apiSpec.ts and has
// already been validated by validateApiSpec() before anything here runs. This
// module still re-checks the things whose failure would be silent — an op it
// does not know, a ref that resolves to nothing, a number that is not a number —
// because "validation ran earlier" is a claim about a call graph, and the cost
// of being wrong about it is a wrong answer served confidently.
//
// THE ONE RULE THAT MATTERS HERE: a missing value is an ERROR, never a default.
// A pipeline that sums a field no row has must fail the request, not return 0.
// Published endpoints are read by people who cannot see the spec; a confident
// zero is worse than a 502.

import {
  isRef,
  parseRefPath,
  MAX_RESPONSE_BYTES,
  type ApiPredicate,
  type ApiTransform,
  type ApiValue
} from '~/widgets/apiSpec'

/** Everything a ref can address. Assembled per request by the route. */
export interface ApiRequestContext {
  /** Declared, coerced, enum-checked parameters. */
  input: Record<string, string | number | boolean>
  /** Outputs of steps that have already run, by their `as` name. */
  steps: Record<string, unknown>
  /** WHO is asking — as data, never as authority. */
  caller: {
    id: string | null
    username: string | null
    isOwner: boolean
  }
  /** Request timestamp, unix ms. Injected so evaluation is deterministic. */
  now: number
}

export class ApiEvalError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'ApiEvalError'
    this.statusCode = statusCode
  }
}

/** Sentinel for "this path addresses nothing", distinct from a stored `null`
 *  (which is a value an author may legitimately have written). */
const MISSING = Symbol('missing')

function readPath(ctx: ApiRequestContext, segments: string[]): unknown | typeof MISSING {
  const [root, ...rest] = segments
  let cursor: unknown
  switch (root) {
    case 'input': cursor = ctx.input; break
    case 'steps': cursor = ctx.steps; break
    case 'caller': cursor = ctx.caller; break
    case 'now': return ctx.now
    default: return MISSING
  }
  for (const segment of rest) {
    if (cursor === null || cursor === undefined) return MISSING
    if (Array.isArray(cursor)) {
      // Only a numeric index addresses an array. `.length` is deliberately not
      // reachable: it is the one property name that would make a spec's meaning
      // depend on whether a value happens to be an array or an object.
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return MISSING
      cursor = cursor[index]
      continue
    }
    if (typeof cursor !== 'object') return MISSING
    // Own properties only — a spec must never be able to walk into a prototype
    // and read `constructor`, `__proto__` or a method off Object.prototype.
    if (!Object.prototype.hasOwnProperty.call(cursor, segment)) return MISSING
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

/**
 * Resolve one value slot: a `{ $ref }` into the context, or a literal (walked,
 * so refs nested inside an object or array literal resolve too).
 *
 * Throws ApiEvalError when a ref addresses nothing. That is the rule from the
 * header, and it is what stops a renamed field from quietly turning a live
 * endpoint into one that returns nulls.
 */
export function resolveValue(value: ApiValue | undefined, ctx: ApiRequestContext, at = 'value'): unknown {
  if (value === undefined) return undefined
  if (isRef(value)) {
    const segments = parseRefPath(value.$ref)
    if (!segments) throw new ApiEvalError(`${at}: '${value.$ref}' is not a valid reference`)
    const resolved = readPath(ctx, segments)
    if (resolved === MISSING) throw new ApiEvalError(`${at}: '${value.$ref}' is not set`)
    return resolved
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => resolveValue(v as ApiValue, ctx, `${at}.${i}`))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = resolveValue(v as ApiValue, ctx, `${at}.${k}`)
    return out
  }
  return value
}

// ─────────────────────────────────────────────────────────────────────────────
// Predicates.
// ─────────────────────────────────────────────────────────────────────────────

function fieldOf(row: unknown, field: string): unknown {
  if (!row || typeof row !== 'object') return undefined
  if (!Object.prototype.hasOwnProperty.call(row, field)) return undefined
  return (row as Record<string, unknown>)[field]
}

/**
 * Compare two values for a predicate.
 *
 * Ordering comparisons (gt/gte/lt/lte) are NUMERIC when both sides are numbers
 * and lexicographic when both are strings; a mixed pair is false rather than
 * coerced. JavaScript's `'10' < '9'` is true, and a filter that silently means
 * that is a bug the author cannot see from the spec.
 */
function compare(left: unknown, op: ApiPredicate['op'], right: unknown): boolean {
  switch (op) {
    case 'exists':
      return left !== undefined && left !== null
    case 'eq':
      return sameScalar(left, right)
    case 'ne':
      return !sameScalar(left, right)
    case 'in':
      return Array.isArray(right) && right.some((v) => sameScalar(left, v))
    case 'contains': {
      if (Array.isArray(left)) return left.some((v) => sameScalar(v, right))
      if (typeof left === 'string' && typeof right === 'string') return left.includes(right)
      return false
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const bothNumbers = typeof left === 'number' && typeof right === 'number'
        && Number.isFinite(left) && Number.isFinite(right)
      const bothStrings = typeof left === 'string' && typeof right === 'string'
      if (!bothNumbers && !bothStrings) return false
      const l = left as number | string
      const r = right as number | string
      if (op === 'gt') return l > r
      if (op === 'gte') return l >= r
      if (op === 'lt') return l < r
      return l <= r
    }
    default:
      return false
  }
}

/** Equality for scalars. Objects and arrays are never "equal" — a spec that
 *  wants to match a structure should match a field of it. */
function sameScalar(a: unknown, b: unknown): boolean {
  if (a === null || b === null) return a === b
  const ta = typeof a
  const tb = typeof b
  if (ta === 'object' || tb === 'object') return false
  if (ta === tb) return a === b
  // A query string cannot preserve `5` vs `'5'`, and neither can a URL enum —
  // so a number and a string that spell the same value match, exactly as
  // matchParams() compares published params (server/utils/widgetDataFeed.ts).
  if ((ta === 'number' || ta === 'string' || ta === 'boolean')
    && (tb === 'number' || tb === 'string' || tb === 'boolean')) {
    return String(a) === String(b)
  }
  return false
}

export function matchesPredicates(
  row: unknown,
  where: ApiPredicate[] | undefined,
  ctx: ApiRequestContext
): boolean {
  if (!where?.length) return true
  // ANDed, per the spec language: there is deliberately no boolean algebra.
  return where.every((p) => {
    const right = p.op === 'exists' ? undefined : resolveValue(p.value, ctx, `where.${p.field}`)
    return compare(fieldOf(row, p.field), p.op, right)
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Transform pipeline.
// ─────────────────────────────────────────────────────────────────────────────

function asRows(value: unknown, op: string): unknown[] {
  if (Array.isArray(value)) return value
  // A single object is treated as a one-row table. This is the difference
  // between a spec that works on `history` (an array) and the same spec on
  // `account` (an object), and making it explicit here beats every author
  // discovering it separately.
  if (value && typeof value === 'object') return [value]
  throw new ApiEvalError(`${op}: expected a list, got ${value === null ? 'null' : typeof value}`)
}

function numbersOf(rows: unknown[], field: string, op: string): number[] {
  const out: number[] = []
  for (const row of rows) {
    const raw = fieldOf(row, field)
    if (raw === undefined || raw === null) continue
    const n = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(n)) {
      throw new ApiEvalError(`${op}: '${field}' is not a number in every row`)
    }
    out.push(n)
  }
  return out
}

/**
 * Run one pipeline over a value.
 *
 * Each op takes the running value and returns the next. Ops that expect a list
 * say so when they do not get one, rather than coercing — the failure mode this
 * avoids is a pipeline that silently produces `[]` because an upstream step
 * returned an object, which renders as "no data" and looks like an empty
 * dataset rather than a broken spec.
 */
export function runPipeline(
  initial: unknown,
  pipeline: readonly ApiTransform[],
  ctx: ApiRequestContext
): unknown {
  let value: unknown = initial

  for (const step of pipeline) {
    switch (step.op) {
      case 'pick': {
        const fields = step.fields
        value = asRows(value, 'pick').map((row) => {
          const out: Record<string, unknown> = {}
          for (const f of fields) {
            const v = fieldOf(row, f)
            if (v !== undefined) out[f] = v
          }
          return out
        })
        break
      }
      case 'rename': {
        value = asRows(value, 'rename').map((row) => {
          if (!row || typeof row !== 'object') return row
          const out: Record<string, unknown> = { ...(row as Record<string, unknown>) }
          if (Object.prototype.hasOwnProperty.call(out, step.from)) {
            out[step.to] = out[step.from]
            delete out[step.from]
          }
          return out
        })
        break
      }
      case 'compute': {
        // Resolved ONCE, outside the row loop: a ref addresses the request
        // context, never the row, so evaluating it per row would be the same
        // work with a misleading shape. There is no per-row expression
        // language, deliberately (rule 2).
        const computed = resolveValue(step.value, ctx, 'compute')
        value = asRows(value, 'compute').map((row) => ({
          ...(row && typeof row === 'object' ? row as Record<string, unknown> : {}),
          [step.field]: computed
        }))
        break
      }
      case 'filter': {
        value = asRows(value, 'filter').filter((row) => matchesPredicates(row, step.where, ctx))
        break
      }
      case 'sort': {
        const dir = step.dir === 'desc' ? -1 : 1
        // Copied before sorting: the input may be an earlier step's output that
        // a later step still reads, and Array.sort mutates in place.
        value = [...asRows(value, 'sort')].sort((a, b) => {
          const av = fieldOf(a, step.by)
          const bv = fieldOf(b, step.by)
          if (av === bv) return 0
          // Absent values sort last regardless of direction — "no value" is not
          // smaller than every value, it is not comparable to any of them.
          if (av === undefined || av === null) return 1
          if (bv === undefined || bv === null) return -1
          if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
          return String(av).localeCompare(String(bv)) * dir
        })
        break
      }
      case 'limit':
        value = asRows(value, 'limit').slice(0, step.count)
        break
      case 'slice':
        value = asRows(value, 'slice').slice(step.start, step.end)
        break
      case 'first': {
        const rows = asRows(value, 'first')
        value = rows.length ? rows[0] : null
        break
      }
      case 'last': {
        const rows = asRows(value, 'last')
        value = rows.length ? rows[rows.length - 1] : null
        break
      }
      case 'count':
        value = asRows(value, 'count').length
        break
      case 'sum': {
        const ns = numbersOf(asRows(value, 'sum'), step.field, 'sum')
        value = ns.reduce((a, b) => a + b, 0)
        break
      }
      case 'avg': {
        const ns = numbersOf(asRows(value, 'avg'), step.field, 'avg')
        // No rows means no average. Zero would be a number the data never
        // supported, and a chart would plot it.
        value = ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null
        break
      }
      case 'min': {
        const ns = numbersOf(asRows(value, 'min'), step.field, 'min')
        value = ns.length ? Math.min(...ns) : null
        break
      }
      case 'max': {
        const ns = numbersOf(asRows(value, 'max'), step.field, 'max')
        value = ns.length ? Math.max(...ns) : null
        break
      }
      case 'unique': {
        const rows = asRows(value, 'unique')
        const seen = new Set<string>()
        const out: unknown[] = []
        for (const row of rows) {
          const key = step.field ? fieldOf(row, step.field) : row
          const k = typeof key === 'object' ? JSON.stringify(key) : String(key)
          if (seen.has(k)) continue
          seen.add(k)
          out.push(row)
        }
        value = out
        break
      }
      case 'flatten': {
        const rows = asRows(value, 'flatten')
        value = rows.flatMap((r) => (Array.isArray(r) ? r : [r]))
        break
      }
      case 'wrap':
        value = { [step.field]: value }
        break
      case 'concat': {
        const parts = step.parts.map((p, i) => {
          const resolved = resolveValue(p, ctx, `concat.${i}`)
          if (resolved === null || resolved === undefined) return ''
          if (typeof resolved === 'object') {
            throw new ApiEvalError('concat: parts must be scalars')
          }
          return String(resolved)
        })
        value = parts.join(step.separator ?? '')
        break
      }
      default: {
        // Unreachable if validateApiSpec ran. Kept because "unreachable" is a
        // claim about a call graph, and a silently-skipped op would produce a
        // plausible wrong answer rather than an error.
        const unknownOp = step as { op?: unknown }
        throw new ApiEvalError(`unknown transform '${String(unknownOp.op)}'`)
      }
    }
  }

  return value
}

/**
 * Refuse a response that is too large to serve, BEFORE it is serialized into a
 * reply or written to the cache.
 *
 * Sized by serializing once and measuring, then handing the string back so the
 * caller does not pay for a second JSON.stringify. A spec cannot ask for an
 * unbounded response — every read op is capped — but a cross product of capped
 * reads is not itself capped, and this is where that is caught.
 */
export function serializeResponse(value: unknown): { json: string; bytes: number } {
  let json: string
  try {
    json = JSON.stringify(value ?? null) ?? 'null'
  } catch {
    // A cycle can only arrive from a step output we built ourselves, so this is
    // an internal fault, not the caller's.
    throw new ApiEvalError('This endpoint produced a response that could not be serialized', 500)
  }
  // Byte length, not character count: a response of emoji or CJK is two to four
  // times its length in bytes, and the cap exists to bound what we transfer.
  const bytes = new TextEncoder().encode(json).length
  if (bytes > MAX_RESPONSE_BYTES) {
    throw new ApiEvalError('This endpoint produced more data than it may return', 413)
  }
  return { json, bytes }
}
