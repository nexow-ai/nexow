// Server-only ClickHouse helpers: the HTTP endpoint URL builder and the read-only
// SQL guard. Kept out of app/ (browser) code so the guard is the AUTHORITATIVE
// boundary — a widget's SQL transits the proxy route, and the proxy (not the
// client adapter) decides what may run.
//
// ClickHouse exposes an HTTP interface: a query is POSTed as the request body to
// `<baseUrl>/` with credentials in the X-ClickHouse-User / X-ClickHouse-Key
// headers and per-request settings (read-only, row caps, default format) as query
// string params. We append `FORMAT JSON` semantics via `default_format=JSON` so
// the response is `{ meta, data, rows, statistics }` without rewriting the SQL.

/** Statements a widget may run: pure reads. Anything else (INSERT, ALTER, CREATE,
 *  DROP, TRUNCATE, RENAME, SET, GRANT, OPTIMIZE, SYSTEM, ATTACH, …) is rejected
 *  before it ever reaches ClickHouse — defense in depth alongside the readonly=1
 *  request setting the proxy also sends. */
const READ_ONLY_LEADERS = ['select', 'with', 'show', 'describe', 'desc', 'explain', 'exists']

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
export function isReadOnlySql(sql: string): boolean {
  const s = stripLeadingNoise(sql || '')
  if (!s) return false
  // Reject stacked statements: allow a single optional trailing semicolon only.
  const trimmedTrailing = s.replace(/;\s*$/, '')
  if (trimmedTrailing.includes(';')) return false
  const leader = trimmedTrailing.toLowerCase().match(/^[a-z]+/)?.[0]
  return !!leader && READ_ONLY_LEADERS.includes(leader)
}

/** Normalize a user-supplied ClickHouse endpoint into a base origin we POST to.
 *  Requires http/https; strips any path/query so we always hit `<origin>/`. Throws
 *  on a malformed or non-http(s) URL (e.g. `file:`), which would otherwise be an
 *  SSRF foot-gun. The user owns the target (it's their database), so private hosts
 *  are allowed — this only blocks non-http schemes and unparseable input. */
export function clickhouseBaseUrl(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) throw new Error('ClickHouse endpoint URL is required')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('ClickHouse endpoint must be a full URL, e.g. https://host:8443')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ClickHouse endpoint must use http or https')
  }
  return url.origin
}

/** Map an upstream ClickHouse failure to a {statusCode, statusMessage}. ClickHouse
 *  returns plain-text errors (often prefixed `Code: NNN.`) on a non-2xx, so prefer
 *  the response body text, falling back to the thrown message. */
export function clickhouseError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { statusCode?: number; status?: number; data?: unknown; message?: string }
  const statusCode = e.statusCode || e.status || 502
  const body = typeof e.data === 'string' ? e.data : ''
  const raw = (body || e.message || 'ClickHouse request failed').toString().trim()
  // ClickHouse error bodies can be long stack-ish text; keep the first line.
  const statusMessage = raw.split('\n')[0]!.slice(0, 300)
  return { statusCode, statusMessage }
}
