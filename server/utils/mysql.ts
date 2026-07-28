// Server-only MySQL helpers: the read-only SQL guard, the port parser, the SSL
// mapper, the mysql2-result normalizer and the error mapper. Kept out of app/
// (browser) code so the read-only guard is the AUTHORITATIVE boundary — a widget's
// SQL transits the proxy route, and the proxy (not the client adapter) decides what
// may run. The network (the `mysql2` driver) lives in the route; everything here is
// pure and unit-tested.
//
// MySQL speaks a binary wire protocol over TCP (no HTTP interface), so like
// Postgres the proxy uses a driver (`mysql2/promise`) to connect. Read-only is
// enforced two ways, defense in depth: (1) this lexical guard rejects anything that
// isn't a single read statement, and (2) the route runs
// `SET SESSION TRANSACTION READ ONLY` before the user SQL — with autocommit every
// statement is its own transaction, so MySQL itself rejects any write that slips
// past (errno 1792). The driver keeps `multipleStatements` off, a third belt
// against stacked-statement riders.

/** Statements a widget may run: pure reads. Anything else (INSERT, UPDATE, DELETE,
 *  REPLACE, ALTER, CREATE, DROP, TRUNCATE, RENAME, GRANT, SET, LOAD, CALL, LOCK, …)
 *  is rejected before it ever reaches the database. `desc` is MySQL's short form of
 *  `describe`. */
const READ_ONLY_LEADERS = ['select', 'with', 'show', 'describe', 'desc', 'explain']

/** Strip leading SQL comments and whitespace so the guard sees the real leading
 *  keyword (a `-- comment\nDROP …` can't sneak past). MySQL additionally treats
 *  `#` as a line comment, so that form is peeled too. */
function stripLeadingNoise(sql: string): string {
  let s = sql.trim()
  // Repeatedly peel block comments and single-line comments off the front.
  for (;;) {
    if (s.startsWith('--') || s.startsWith('#')) {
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
export function isReadOnlyMysqlSql(sql: string): boolean {
  const s = stripLeadingNoise(sql || '')
  if (!s) return false
  // Reject stacked statements: allow a single optional trailing semicolon only.
  const trimmedTrailing = s.replace(/;\s*$/, '')
  if (trimmedTrailing.includes(';')) return false
  const leader = trimmedTrailing.toLowerCase().match(/^[a-z]+/)?.[0]
  return !!leader && READ_ONLY_LEADERS.includes(leader)
}

/** Parse a connect-form port (string or number) into a valid TCP port. Empty input
 *  defaults to MySQL's 3306; anything non-integer or out of range throws. */
export function parseMysqlPort(raw: string | number | undefined): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 3306
  const n = Number(String(raw).trim())
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error('MySQL port must be an integer between 1 and 65535')
  }
  return n
}

/** Map a connect-form `ssl` mode to the `mysql2` connection `ssl` option.
 *  - `disable` (default) → no TLS, for localhost / private networks.
 *  - `require` → TLS without verifying the certificate chain — the common setting
 *    for managed MySQL (RDS, PlanetScale, Aiven) presenting a non-public CA.
 *  - `verify-full` → TLS with full chain verification. */
export function mysqlSslConfig(ssl: string | undefined): undefined | { rejectUnauthorized: boolean } {
  switch ((ssl || 'disable').trim().toLowerCase()) {
    case 'require':
    case 'prefer':
      return { rejectUnauthorized: false }
    case 'verify-ca':
    case 'verify-full':
      return { rejectUnauthorized: true }
    default:
      return undefined
  }
}

/** The normalized query result shape returned to the browser adapter (mirrors the
 *  app-side `QueryResult` without importing it across the app/server boundary). */
export interface MysqlQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/** The subset of a mysql2 field packet we read. Declared locally so this module
 *  stays free of the `mysql2` import and is unit-testable with plain objects. */
export interface MysqlFieldLike {
  name?: string
}

/** Hard ceiling on rows returned to a widget, regardless of the requested limit. */
export const MYSQL_MAX_ROWS = 50_000

/** Normalize a mysql2 `query()` result into a JSON-safe QueryResult, capped to
 *  `maxRows`. Column order comes from the driver's field packets (preserving
 *  SELECT order); if absent it falls back to the union of row keys. Rows are
 *  already plain objects keyed by column name; they cross the HTTP hop — and thus
 *  JSON serialization — so Dates arrive as ISO strings, DECIMALs as strings, etc.
 *  A non-array `rows` (an OkPacket from a write) can't happen behind the guard but
 *  is normalized to an empty result rather than crashing. */
export function mapMysqlResult(
  rawRows: unknown,
  fields: MysqlFieldLike[] | undefined,
  maxRows = MYSQL_MAX_ROWS
): MysqlQueryResult {
  const all = Array.isArray(rawRows) ? (rawRows as Record<string, unknown>[]) : []
  const rows = all.length > maxRows ? all.slice(0, maxRows) : all
  let columns = (fields ?? []).map((f) => String(f?.name ?? '')).filter(Boolean)
  if (!columns.length && rows.length) {
    const seen = new Set<string>()
    for (const row of rows) for (const k of Object.keys(row)) seen.add(k)
    columns = [...seen]
  }
  return { columns, rows, rowCount: rows.length }
}

/** Map a mysql2 / connection failure to a `{ statusCode, statusMessage }`.
 *  Connection and auth failures are the user's to fix (400); everything else is
 *  treated as an upstream/database error (502). mysql2 errors carry a symbolic
 *  `code` like `ER_ACCESS_DENIED_ERROR`; Node socket errors carry an `errno`-style
 *  `code` like `ECONNREFUSED`. */
export function mysqlError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { code?: string; errno?: number; message?: string }
  const code = e?.code
  const message = (e?.message || 'MySQL request failed').toString().split('\n')[0]!.slice(0, 300)

  // Network-level failures reaching the host.
  if (code === 'ECONNREFUSED') return { statusCode: 400, statusMessage: 'Connection refused — is MySQL reachable at that host and port?' }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { statusCode: 400, statusMessage: 'Host not found — check the MySQL host name' }
  if (code === 'ETIMEDOUT') return { statusCode: 400, statusMessage: 'Connection to MySQL timed out' }

  // Common MySQL server errors worth a friendlier message.
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_DBACCESS_DENIED_ERROR') {
    return { statusCode: 400, statusMessage: 'MySQL authentication failed — check the username and password' }
  }
  if (code === 'ER_BAD_DB_ERROR') return { statusCode: 400, statusMessage: 'That MySQL database does not exist' }
  if (code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION') {
    return { statusCode: 400, statusMessage: 'Read-only connection: only SELECT/WITH/SHOW/DESCRIBE/EXPLAIN are allowed' }
  }

  // Any other ER_* server error (bad SQL, unknown table/column, …) is the user's
  // query to fix; surface MySQL's own first line.
  if (code && code.startsWith('ER_')) return { statusCode: 400, statusMessage: message }
  return { statusCode: 502, statusMessage: message }
}
