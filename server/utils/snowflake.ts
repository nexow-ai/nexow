// Server-only Snowflake helpers: the read-only SQL guard, the account→host
// builder, the REST-result normalizer and the error mapper. Kept out of app/
// (browser) code so the read-only guard is the AUTHORITATIVE boundary — a widget's
// SQL transits the proxy route, and the proxy (not the client adapter) decides
// what may run. The network lives in the route; everything here is pure and
// unit-tested.
//
// NO DRIVER. Snowflake's official Node driver drags native/socket baggage the
// Cloudflare Workers bundle cannot carry, but Snowflake also exposes the SQL REST
// API v2 (POST https://<account>.snowflakecomputing.com/api/v2/statements) which
// is plain fetch + JSON — so the proxy speaks that. Auth is a PROGRAMMATIC ACCESS
// TOKEN (PAT): the REST API does NOT accept classic passwords, which is why the
// error mapper turns a 401 into an explicit "create a PAT" message rather than a
// generic auth failure.
//
// Result shape: `resultSetMetaData.rowType` names + types the columns, and `data`
// is an array of ROWS-AS-STRING-ARRAYS (every value arrives as a string or null),
// so the mapper both zips rows into objects and coerces numeric/boolean types back.

/** Statements a widget may run: pure reads. Anything else (INSERT, UPDATE, DELETE,
 *  MERGE, ALTER, CREATE, DROP, TRUNCATE, GRANT, COPY, CALL, USE, SET, …) is
 *  rejected before it ever reaches Snowflake. `desc` is the short form of
 *  `describe`. */
const READ_ONLY_LEADERS = ['select', 'with', 'show', 'describe', 'desc', 'explain']

/** Strip leading SQL comments and whitespace so the guard sees the real leading
 *  keyword (a `-- comment\nDROP …` can't sneak past). Snowflake additionally
 *  treats `//` as a line comment, so that form is peeled too. */
function stripLeadingNoise(sql: string): string {
  let s = sql.trim()
  // Repeatedly peel block comments and single-line comments off the front.
  for (;;) {
    if (s.startsWith('--') || s.startsWith('//')) {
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
export function isReadOnlySnowflakeSql(sql: string): boolean {
  const s = stripLeadingNoise(sql || '')
  if (!s) return false
  // Reject stacked statements: allow a single optional trailing semicolon only.
  const trimmedTrailing = s.replace(/;\s*$/, '')
  if (trimmedTrailing.includes(';')) return false
  const leader = trimmedTrailing.toLowerCase().match(/^[a-z]+/)?.[0]
  return !!leader && READ_ONLY_LEADERS.includes(leader)
}

/** Build the REST host from the user's account identifier. Accepts both the
 *  preferred `orgname-accountname` form and legacy locator forms like
 *  `xy12345.us-east-1` (dots become subdomain labels). Restricted to hostname-safe
 *  characters so a crafted "account" can't redirect the proxy elsewhere — the host
 *  is always `<account>.snowflakecomputing.com`. */
export function snowflakeHost(account: string | undefined): string {
  const a = (account || '').trim()
  if (!a) throw new Error('Snowflake account identifier is required (e.g. myorg-myaccount)')
  if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(a)) {
    throw new Error('Snowflake account identifier may only contain letters, digits, "-", "_" and "." (e.g. myorg-myaccount)')
  }
  return `${a}.snowflakecomputing.com`
}

/** The subset of the REST API's column metadata we read. */
export interface SnowflakeRowType {
  name?: string
  /** Snowflake type name, lowercase in v2 responses: 'fixed', 'real', 'text',
   *  'boolean', 'date', 'timestamp_ntz', … */
  type?: string
}

/** The normalized query result shape returned to the browser adapter (mirrors the
 *  app-side `QueryResult` without importing it across the app/server boundary). */
export interface SnowflakeQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/** Hard ceiling on rows returned to a widget, regardless of the requested limit. */
export const SNOWFLAKE_MAX_ROWS = 50_000

/** Zip the REST API's rows-as-string-arrays into objects keyed by column name,
 *  capped to `maxRows`, coercing scalars back from strings by column type:
 *  'fixed'/'real' → Number when finite (integers beyond 2^53 lose precision —
 *  accepted, this is deliberately minimal coercion), 'boolean' → true/false.
 *  Everything else (text, dates, timestamps, variant JSON) stays the string
 *  Snowflake sent. Only the first partition's `data` is mapped — a
 *  multi-partition result is beyond the widget row cap anyway. */
export function mapSnowflakeResult(
  rowType: SnowflakeRowType[] | undefined,
  data: (string | null)[][] | undefined,
  maxRows = SNOWFLAKE_MAX_ROWS
): SnowflakeQueryResult {
  // Positional zip: never filter names, or columns and cells would desync. An
  // unnamed column (never seen in practice) gets a stable placeholder instead.
  const columns = (rowType ?? []).map((c, i) => String(c?.name ?? '') || `col_${i + 1}`)
  const types = (rowType ?? []).map((c) => String(c?.type ?? '').toLowerCase())
  const all = Array.isArray(data) ? data : []
  const capped = all.length > maxRows ? all.slice(0, maxRows) : all
  const rows = capped.map((values) => {
    const row: Record<string, unknown> = {}
    for (let i = 0; i < columns.length; i++) {
      const v = values?.[i] ?? null
      if (v === null) {
        row[columns[i]!] = null
        continue
      }
      const t = types[i]
      if (t === 'fixed' || t === 'real') {
        const n = Number(v)
        row[columns[i]!] = Number.isFinite(n) ? n : v
      } else if (t === 'boolean') {
        row[columns[i]!] = v === 'true' || v === '1'
      } else {
        row[columns[i]!] = v
      }
    }
    return row
  })
  return { columns, rows, rowCount: rows.length }
}

/** Map an upstream Snowflake failure to a `{ statusCode, statusMessage }`.
 *  Snowflake REST errors are JSON `{ code, message, sqlState }` bodies; two cases
 *  get bespoke messages because their raw form actively misleads:
 *  - 401 → the REST API only takes PATs, and a user pasting their working
 *    password would otherwise see a bare "unauthorized" and conclude the
 *    connector is broken.
 *  - 404 with a non-JSON body → *.snowflakecomputing.com is wildcard DNS, so a
 *    typo'd account resolves and serves an HTML "File not Found" page (verified
 *    live) — surfaced as "check the account identifier". */
export function snowflakeError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { statusCode?: number; status?: number; data?: unknown; message?: string }
  const statusCode = e?.statusCode || e?.status || 502
  const data = e?.data as { message?: string; code?: string } | string | undefined

  if (statusCode === 401) {
    return {
      statusCode: 400,
      statusMessage:
        'Snowflake rejected the token. The SQL REST API only accepts a programmatic access token (PAT) — classic passwords do not work. Create one in Snowsight under your user profile → Settings → Authentication → Programmatic access tokens, and paste it as the token.'
    }
  }
  if (statusCode === 404 && (typeof data !== 'object' || data === null)) {
    return {
      statusCode: 400,
      statusMessage: 'Snowflake account not found — check the account identifier (e.g. myorg-myaccount)'
    }
  }

  const upstream = typeof data === 'object' && data !== null ? data.message : typeof data === 'string' ? data : undefined
  const raw = (upstream || e?.message || 'Snowflake request failed').toString().trim()
  const statusMessage = raw.split('\n')[0]!.slice(0, 300)
  // 4xx (bad SQL, missing warehouse, expired token scope) is the user's to fix.
  return { statusCode: statusCode >= 400 && statusCode < 500 ? 400 : 502, statusMessage }
}
