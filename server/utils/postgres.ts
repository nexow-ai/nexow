// Server-only PostgreSQL helpers: the read-only SQL guard, the SSL-mode mapper,
// the port parser, the pg-result normalizer and the error mapper. Kept out of app/
// (browser) code so the read-only guard is the AUTHORITATIVE boundary — a widget's
// SQL transits the proxy route, and the proxy (not the client adapter) decides what
// may run. The network (the `pg` driver) lives in the route; everything here is
// pure and unit-tested.
//
// Postgres speaks a binary wire protocol over TCP (no HTTP interface), so unlike
// ClickHouse the proxy uses the `pg` driver to connect. Read-only is enforced two
// ways, defense in depth: (1) this lexical guard rejects anything that isn't a
// single read statement, and (2) the route opens the session with
// `default_transaction_read_only=on`, so the database itself rejects any write that
// slips past — including `EXPLAIN ANALYZE <writing-statement>`.

/** Statements a widget may run: pure reads. `table`/`values` are Postgres' bare
 *  read forms (`TABLE foo`, `VALUES (1),(2)`); everything else (INSERT, UPDATE,
 *  DELETE, ALTER, CREATE, DROP, TRUNCATE, GRANT, COPY, CALL, DO, SET, …) is
 *  rejected before it ever reaches the database. */
const READ_ONLY_LEADERS = ['select', 'with', 'show', 'table', 'values', 'explain']

/** Strip leading SQL line/block comments and whitespace so the guard sees the real
 *  leading keyword (a `-- comment\nDROP …` can't sneak past). */
function stripLeadingNoise(sql: string): string {
  let s = sql.trim()
  // Repeatedly peel block comments and single-line comments off the front.
  for (;;) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n')
      s = nl === -1 ? '' : s.slice(nl + 1).trimStart()
      continue
    }
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/')
      s = end === -1 ? '' : s.slice(end + 2).trimStart()
      continue
    }
    break
  }
  return s
}

/** True when `sql` is a single read-only statement. Rejects empty input, a leading
 *  keyword outside the read-only set, and stacked statements (a `;` that is not
 *  merely a trailing terminator) so a read can't carry a write rider. */
export function isReadOnlyPgSql(sql: string): boolean {
  const s = stripLeadingNoise(sql || '')
  if (!s) return false
  // Reject stacked statements: allow a single optional trailing semicolon only.
  const trimmedTrailing = s.replace(/;\s*$/, '')
  if (trimmedTrailing.includes(';')) return false
  const leader = trimmedTrailing.toLowerCase().match(/^[a-z]+/)?.[0]
  return !!leader && READ_ONLY_LEADERS.includes(leader)
}

/** Parse a connect-form port (string or number) into a valid TCP port. Empty input
 *  defaults to Postgres' 5432; anything non-integer or out of range throws. */
export function parsePgPort(raw: string | number | undefined): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 5432
  const n = Number(String(raw).trim())
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error('Postgres port must be an integer between 1 and 65535')
  }
  return n
}

/** Map a connect-form `sslmode` to the `pg` client `ssl` option.
 *  - `disable` (default) → no TLS, for localhost / private networks.
 *  - `require` → TLS without verifying the certificate chain — the common setting
 *    for managed Postgres (RDS, Supabase, Neon) that present a non-public CA.
 *  - `verify-full` → TLS with full chain verification. */
export function pgSslConfig(sslmode: string | undefined): false | { rejectUnauthorized: boolean } {
  switch ((sslmode || 'disable').trim().toLowerCase()) {
    case 'require':
    case 'prefer':
      return { rejectUnauthorized: false }
    case 'verify-ca':
    case 'verify-full':
      return { rejectUnauthorized: true }
    default:
      return false
  }
}

/** The normalized query result shape returned to the browser adapter (mirrors the
 *  app-side `QueryResult` without importing it across the app/server boundary). */
export interface PgQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/** The subset of a `pg` query result we read. Declared locally so this module stays
 *  free of the `pg` import and is unit-testable with a plain object. */
export interface PgResultLike {
  fields?: { name?: string }[]
  rows?: Record<string, unknown>[]
}

/** Hard ceiling on rows returned to a widget, regardless of the requested limit. */
export const PG_MAX_ROWS = 50_000

/** Normalize a `pg` result into a JSON-safe QueryResult, capped to `maxRows`.
 *  Column order comes from the driver's `fields` (preserving SELECT order); if
 *  absent (some commands return none) it falls back to the union of row keys.
 *  Rows are already plain objects keyed by column name; they cross the HTTP hop —
 *  and thus JSON serialization — so Dates arrive as ISO strings, etc. */
export function mapPgResult(raw: PgResultLike | null | undefined, maxRows = PG_MAX_ROWS): PgQueryResult {
  const all = Array.isArray(raw?.rows) ? raw!.rows! : []
  const rows = all.length > maxRows ? all.slice(0, maxRows) : all
  let columns = (raw?.fields ?? []).map((f) => String(f?.name ?? '')).filter(Boolean)
  if (!columns.length && rows.length) {
    const seen = new Set<string>()
    for (const row of rows) for (const k of Object.keys(row)) seen.add(k)
    columns = [...seen]
  }
  return { columns, rows, rowCount: rows.length }
}

/** Map a `pg`/connection failure to a `{ statusCode, statusMessage }`. Connection
 *  and auth failures are the user's to fix (400); everything else is treated as an
 *  upstream/database error (502). `pg` errors carry an SQLSTATE `code`; Node socket
 *  errors carry an `errno`-style `code` like `ECONNREFUSED`. */
export function pgError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { code?: string; message?: string; statusCode?: number }
  const code = e?.code
  const message = (e?.message || 'PostgreSQL request failed').toString().split('\n')[0]!.slice(0, 300)

  // Network-level failures reaching the host.
  if (code === 'ECONNREFUSED') return { statusCode: 400, statusMessage: 'Connection refused — is PostgreSQL reachable at that host and port?' }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { statusCode: 400, statusMessage: 'Host not found — check the PostgreSQL host name' }
  if (code === 'ETIMEDOUT') return { statusCode: 400, statusMessage: 'Connection to PostgreSQL timed out' }

  // Common Postgres SQLSTATEs worth a friendlier message.
  if (code === '28P01' || code === '28000') return { statusCode: 400, statusMessage: 'PostgreSQL authentication failed — check the username and password' }
  if (code === '3D000') return { statusCode: 400, statusMessage: 'That PostgreSQL database does not exist' }
  if (code === '25006' || code === '25P02') return { statusCode: 400, statusMessage: 'Read-only connection: only SELECT/WITH/SHOW/TABLE/VALUES/EXPLAIN are allowed' }

  // A SQLSTATE class of 42 (syntax / access-rule) is the user's SQL to fix.
  if (code && /^42/.test(code)) return { statusCode: 400, statusMessage: message }
  return { statusCode: 502, statusMessage: message }
}
