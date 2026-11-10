// The one reading of a `where` and a `sort`, shared by the frontend's ctx.db.query
// planner (bridgeReplies.ts) and the backend's ctx.db row accessors (rows.ts).
//
// The SQL compiler, private.widget_app_rows_where (0166), only understands
// `{ field: { op, value } }`; anything else is a containment match on the stored JSON.
// So `{ score: { gt: 10 } }` reached it as "the score field contains the object
// {gt: 10}", which matches nothing and raises nothing. A builder that spelled a
// comparison the wrong way got an empty page and no clue why. Every spelling is read
// here instead, and what cannot be run is an error rather than an empty result.
//
// Pure leaf: no Nuxt, no DOM, imported by client and server alike.

/** What private.widget_app_rows_where compiles. Anything else raises 'badOp' there. */
export const WHERE_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains'] as const
export type WhereOp = (typeof WHERE_OPS)[number]

const SUPPORTED = new Set<string>(WHERE_OPS)

/** Spelled like operators, compiled by nothing. Recognised so `{ name: { like: 'a%' } }`
 *  is refused by name; unrecognised keys stay a containment match, because a plain
 *  object value (`{ meta: { venue: 'x' } }`) has to keep working. */
const LOOKS_LIKE_AN_OP = new Set(['neq', 'nin', 'like', 'ilike', 'startsWith', 'endsWith', 'exists', 'between', 'not'])

/** The field shape the SQL accepts (0166), so a bad name is refused before the RPC. */
export const WHERE_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

export type WhereClause =
  /** `{ field: value }`: a containment match on the stored document. */
  | { kind: 'match'; field: string; value: unknown }
  | { kind: 'op'; field: string; op: WhereOp; value: unknown }

/** `operator` failures are about the comparison asked for, which the client refuses
 *  with its pinned "query it from the backend" line; `shape` failures are a malformed
 *  filter on either side. */
export type WhereParse =
  | { ok: true; clauses: WhereClause[] }
  | { ok: false; kind: 'operator' | 'shape'; error: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function isOperatorKey(key: string): boolean {
  // `{ GT: 10 }` / `{ Gte: 5 }`: refused by name (the SQL is case-sensitive) rather than
  // read as a nested document field nobody stores.
  return SUPPORTED.has(key) || SUPPORTED.has(key.toLowerCase()) || LOOKS_LIKE_AN_OP.has(key) || key.startsWith('$')
}

const SUPPORTED_LIST = WHERE_OPS.join(', ')

type ClauseParse = { ok: true; clause: WhereClause } | { ok: false; kind: 'operator' | 'shape'; error: string }

function operatorClause(field: string, op: string, value: unknown): ClauseParse {
  if (!SUPPORTED.has(op)) {
    return { ok: false, kind: 'operator', error: `where.${field}: unknown operator '${op}' (supported: ${SUPPORTED_LIST})` }
  }
  if (op === 'in' && !Array.isArray(value)) {
    return { ok: false, kind: 'operator', error: `where.${field}: 'in' needs an array of values` }
  }
  return { ok: true, clause: { kind: 'op', field, op: op as WhereOp, value } }
}

function parseValue(field: string, value: unknown): ClauseParse {
  if (isPlainObject(value)) {
    // Matches the SQL's own test: any object with a string `op` is an operator form.
    if (typeof value.op === 'string') {
      if (!('value' in value)) {
        return { ok: false, kind: 'operator', error: `where.${field}: { op: '${value.op}' } needs a value. To match a stored object that has an op field, use { op: 'contains', value: {...} }` }
      }
      return operatorClause(field, value.op, value.value)
    }
    const keys = Object.keys(value)
    if (keys.length && keys.every(isOperatorKey)) {
      // The SQL takes one predicate per field, keyed by the field.
      if (keys.length > 1) {
        return { ok: false, kind: 'operator', error: `where.${field}: one operator per field (got ${keys.join(', ')})` }
      }
      return operatorClause(field, keys[0]!, value[keys[0]!])
    }
  }
  return { ok: true, clause: { kind: 'match', field, value } }
}

/**
 * Read an untrusted where object. Accepts `{ f: v }`, `{ f: { op, value } }` and
 * `{ f: { gt: 10 } }`; a plain object value that is no operator shape stays a
 * containment match. `undefined` values are dropped, as JSON would drop them.
 */
export function parseWhere(where: Record<string, unknown>): WhereParse {
  const clauses: WhereClause[] = []
  for (const [field, value] of Object.entries(where)) {
    if (!WHERE_FIELD_RE.test(field)) return { ok: false, kind: 'shape', error: `bad field name '${field}'` }
    if (value === undefined) continue
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      return { ok: false, kind: 'shape', error: `where.${field} must be JSON` }
    }
    const parsed = parseValue(field, value)
    if (!parsed.ok) return parsed
    // `id` is the row's column and is stripped from every stored document, so this
    // predicate could only ever match nothing.
    if (field === 'id') {
      const isEquality = parsed.clause.kind === 'match' || parsed.clause.op === 'eq'
      return { ok: false, kind: isEquality ? 'shape' : 'operator', error: "where.id: id is the row's key, not a document field, so it can never match. Read one row by id, or filter on a field of the document" }
    }
    clauses.push(parsed.clause)
  }
  return { ok: true, clauses }
}

/** The clauses as the `p_where` argument the SQL compiles. Built with fromEntries so
 *  a field named `__proto__` stays a key rather than vanishing from the filter. */
export function whereToSqlArg(clauses: readonly WhereClause[]): Record<string, unknown> {
  return Object.fromEntries(
    clauses.map((c) => [c.field, c.kind === 'op' ? { op: c.op, value: c.value } : c.value])
  )
}

const ROW_COLUMNS = new Map([
  ['createdAt', 'created_at'],
  ['created_at', 'created_at'],
  ['updatedAt', 'updated_at'],
  ['updated_at', 'updated_at'],
  ['id', 'id']
])

/** The row column a sort field names, or null when it is a field of the document. */
export function sortRowColumn(field: string): string | null {
  return ROW_COLUMNS.get(field) ?? null
}

/** A backend sort string as private.widget_app_rows_order reads it: that function
 *  knows `created_at` / `updated_at` / `id` as columns, and would order `createdAt`
 *  by a document field the row does not have. Null for a name it would refuse. */
export function sortToSqlArg(sort: string): string | null {
  const text = sort.trim()
  const desc = text.startsWith('-')
  const field = desc ? text.slice(1) : text
  const column = sortRowColumn(field)
  if (column) return `${desc ? '-' : ''}${column}`
  return WHERE_FIELD_RE.test(field) ? text : null
}
