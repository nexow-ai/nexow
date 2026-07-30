// Server-only BigQuery helpers: the service-account parser, the RS256 JWT
// builder/signer, the OAuth token cache, the read-only SQL guard, the f/v result
// normalizer and the error mapper. Kept out of app/ (browser) code so the guard —
// and above all the SERVICE-ACCOUNT PRIVATE KEY handling — is server-side only.
// The network lives in the route; everything here is pure (crypto is
// deterministic) and unit-tested.
//
// NO DRIVER. Google's @google-cloud/bigquery client is far too heavy for the
// Cloudflare Workers bundle, but BigQuery is a plain REST API once you have an
// OAuth token. The user pastes their service-account JSON; the proxy mints a
// token itself: build a JWT (header/claims base64url), sign it RS256 with
// node:crypto over the PEM private key (nodejs_compat provides createSign on
// Workers), and exchange it at https://oauth2.googleapis.com/token for a ~1h
// access token, cached ~50min per client_email.
//
// READ-ONLY BY SCOPE. The JWT requests only
// https://www.googleapis.com/auth/bigquery.readonly, so the token Google returns
// is INCAPABLE of DML/DDL — that scope is the real read-only boundary. The
// lexical SQL guard below is defense in depth on top, mirroring the other SQL
// venues.

import { createSign } from 'node:crypto'

// ---------------------------------------------------------------------------
// Read-only SQL guard. BigQuery GoogleSQL has no SHOW/DESCRIBE and EXPLAIN is a
// UI affordance, not a statement — so the allow-list is just the two query
// leaders. (Schema questions go through INFORMATION_SCHEMA, which is a SELECT.)
// ---------------------------------------------------------------------------

const READ_ONLY_LEADERS = ['select', 'with']

/** Strip leading SQL comments and whitespace so the guard sees the real leading
 *  keyword (a `-- comment\nDROP …` can't sneak past). BigQuery additionally
 *  treats `#` as a line comment, so that form is peeled too. */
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
export function isReadOnlyBigquerySql(sql: string): boolean {
  const s = stripLeadingNoise(sql || '')
  if (!s) return false
  // Reject stacked statements: allow a single optional trailing semicolon only.
  const trimmedTrailing = s.replace(/;\s*$/, '')
  if (trimmedTrailing.includes(';')) return false
  const leader = trimmedTrailing.toLowerCase().match(/^[a-z]+/)?.[0]
  return !!leader && READ_ONLY_LEADERS.includes(leader)
}

// ---------------------------------------------------------------------------
// Service-account JSON + JWT minting.
// ---------------------------------------------------------------------------

/** The two fields of a service-account key file we actually need. */
export interface ServiceAccount {
  client_email: string
  private_key: string
}

/** Parse the pasted service-account JSON, insisting on the two fields token
 *  minting needs. The messages spell out what to download because "invalid key"
 *  on a paste box is a dead end. */
export function parseServiceAccount(raw: string): ServiceAccount {
  let parsed: unknown
  try {
    parsed = JSON.parse((raw || '').trim())
  } catch {
    throw new Error('Paste the full service-account JSON key file (IAM → Service accounts → Keys → Add key → JSON)')
  }
  const sa = parsed as Partial<ServiceAccount> | null
  if (!sa || typeof sa !== 'object' || typeof sa.client_email !== 'string' || !sa.client_email) {
    throw new Error('Service-account JSON is missing "client_email" — paste the whole key file, not just the key')
  }
  if (typeof sa.private_key !== 'string' || !sa.private_key.includes('PRIVATE KEY')) {
    throw new Error('Service-account JSON is missing a PEM "private_key" — paste the whole key file, not just the key')
  }
  return { client_email: sa.client_email, private_key: sa.private_key }
}

/** RFC 7515 base64url: standard base64 with the URL-safe alphabet, no padding. */
export function b64url(input: Buffer | string): string {
  return (typeof input === 'string' ? Buffer.from(input, 'utf8') : input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** The OAuth token endpoint — both the JWT audience and where it is exchanged. */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

/** The one scope the proxy ever requests: read-only BigQuery. This is the
 *  authoritative read-only boundary — a token minted with it cannot run DML/DDL
 *  no matter what SQL reaches the API. */
export const BIGQUERY_SCOPE = 'https://www.googleapis.com/auth/bigquery.readonly'

/** Build the JWT claim set for a service-account bearer grant (pure — `nowSec`
 *  injected for tests). Google requires iss = the service account, aud = the
 *  token endpoint, and caps exp at one hour out. */
export function buildBigqueryClaims(clientEmail: string, nowSec: number): Record<string, string | number> {
  return {
    iss: clientEmail,
    scope: BIGQUERY_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSec,
    exp: nowSec + 3600
  }
}

/** Assemble and RS256-sign the JWT: base64url(header).base64url(claims) signed
 *  with the service account's PEM key via node:crypto (SHA-256 + RSASSA-PKCS1-v1_5
 *  — deterministic, so tests can round-trip verify with a throwaway key). */
export function signBigqueryJwt(sa: ServiceAccount, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify(buildBigqueryClaims(sa.client_email, nowSec)))
  const signingInput = `${header}.${claims}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  const signature = b64url(signer.sign(sa.private_key))
  return `${signingInput}.${signature}`
}

// ---------------------------------------------------------------------------
// Token cache. Google access tokens live ~60min; caching ~50min per
// client_email means one signature + one token round-trip per key per Worker
// instance, not per query. Never keyed by (or storing) the private key.
// ---------------------------------------------------------------------------

export const BQ_TOKEN_TTL_MS = 50 * 60_000

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

/** The cached access token for a service account, or null when absent/expired. */
export function getCachedBigqueryToken(clientEmail: string, nowMs = Date.now()): string | null {
  const hit = tokenCache.get(clientEmail)
  if (!hit || hit.expiresAt <= nowMs) return null
  return hit.token
}

/** Cache a freshly minted access token for ~50 minutes. */
export function setCachedBigqueryToken(clientEmail: string, token: string, nowMs = Date.now()): void {
  tokenCache.set(clientEmail, { token, expiresAt: nowMs + BQ_TOKEN_TTL_MS })
}

/** Test hook: the cache is module-level state, so suites reset it between cases. */
export function clearBigqueryTokenCache(): void {
  tokenCache.clear()
}

// ---------------------------------------------------------------------------
// Result mapping. jobs.query returns `schema.fields` ([{name, type, mode}]) and
// rows in the wire-efficient f/v format: each row is {f: [{v: value}, …]} in
// field order, where v is a string for scalars, {f:[…]} for a RECORD, and an
// array of {v} wrappers for REPEATED fields.
// ---------------------------------------------------------------------------

export interface BigqueryField {
  name?: string
  /** BigQuery type name, e.g. 'INTEGER', 'FLOAT', 'STRING', 'BOOLEAN', 'RECORD'. */
  type?: string
  /** 'NULLABLE' | 'REQUIRED' | 'REPEATED'. */
  mode?: string
}

/** One f/v cell: string scalar, null, a nested record, or a repeated wrapper. */
export type BigqueryCell = string | null | { f?: { v?: unknown }[] } | { v?: unknown }[]

export interface BigqueryRow {
  f?: { v?: BigqueryCell }[]
}

/** The normalized query result shape returned to the browser adapter (mirrors the
 *  app-side `QueryResult` without importing it across the app/server boundary). */
export interface BigqueryQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/** Hard ceiling on rows returned to a widget, regardless of the requested limit. */
export const BIGQUERY_MAX_ROWS = 50_000

const NUMERIC_TYPES = new Set(['INTEGER', 'INT64', 'FLOAT', 'FLOAT64', 'NUMERIC', 'BIGNUMERIC'])

/** Peel the f/v wrappers off a nested value so a REPEATED/RECORD cell stringifies
 *  to readable JSON instead of `[{"v":…}]` noise. Field names of nested records
 *  are not reconstructed — deliberately minimal, positional arrays suffice. */
function unwrapNested(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (Array.isArray(v)) return v.map((item) => unwrapNested((item as { v?: unknown })?.v ?? item))
  if (typeof v === 'object') {
    const f = (v as { f?: { v?: unknown }[] }).f
    if (Array.isArray(f)) return f.map((cell) => unwrapNested(cell?.v))
    return v
  }
  return v
}

/** Map schema.fields + f/v rows into the normalized QueryResult, capped to
 *  `maxRows`. Scalars are coerced by declared type (numbers → Number — INT64
 *  beyond 2^53 loses precision, accepted; BOOLEAN → true/false); REPEATED and
 *  RECORD cells are unwrapped then JSON-stringified so every cell stays a JSON
 *  scalar a table widget can render. */
export function mapBigqueryResult(
  fields: BigqueryField[] | undefined,
  rawRows: BigqueryRow[] | undefined,
  maxRows = BIGQUERY_MAX_ROWS
): BigqueryQueryResult {
  // Positional zip: never filter names, or columns and f/v cells would desync.
  // An unnamed field (never seen in practice) gets a stable placeholder instead.
  const columns = (fields ?? []).map((f, i) => String(f?.name ?? '') || `col_${i + 1}`)
  const all = Array.isArray(rawRows) ? rawRows : []
  const capped = all.length > maxRows ? all.slice(0, maxRows) : all
  const rows = capped.map((r) => {
    const row: Record<string, unknown> = {}
    const cells = Array.isArray(r?.f) ? r.f : []
    for (let i = 0; i < columns.length; i++) {
      const field = fields![i]!
      const v = cells[i]?.v ?? null
      if (v === null) {
        row[columns[i]!] = null
      } else if (field.mode === 'REPEATED' || field.type === 'RECORD' || field.type === 'STRUCT' || typeof v === 'object') {
        row[columns[i]!] = JSON.stringify(unwrapNested(v))
      } else if (NUMERIC_TYPES.has(String(field.type))) {
        const n = Number(v)
        row[columns[i]!] = Number.isFinite(n) ? n : v
      } else if (field.type === 'BOOLEAN' || field.type === 'BOOL') {
        row[columns[i]!] = v === 'true'
      } else {
        row[columns[i]!] = v
      }
    }
    return row
  })
  return { columns, rows, rowCount: rows.length }
}

/** Map a Google API failure to a `{ statusCode, statusMessage }`. Two JSON error
 *  shapes upstream: the OAuth endpoint returns {error, error_description} (a bad
 *  or revoked key surfaces here, commonly `invalid_grant`), and the BigQuery API
 *  returns {error: {code, message, status}}. Auth/permission/SQL problems are the
 *  user's to fix (400); everything else is an upstream error (502). */
export function bigqueryError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { statusCode?: number; status?: number; data?: unknown; message?: string }
  const statusCode = e?.statusCode || e?.status || 502
  const data = e?.data as
    | { error?: string | { code?: number; message?: string }; error_description?: string }
    | undefined

  // OAuth token endpoint shape: {"error":"invalid_grant","error_description":…}.
  if (typeof data?.error === 'string') {
    const detail = data.error_description ? ` — ${data.error_description}` : ''
    return {
      statusCode: 400,
      statusMessage: `Google rejected the service-account key (${data.error}${detail}). Check the pasted JSON key and that the account still exists.`
    }
  }

  // BigQuery API shape: {"error":{"code":403,"message":…,"status":…}}.
  const apiError = typeof data?.error === 'object' && data.error !== null ? data.error : undefined
  const upstream = apiError?.message || e?.message || 'BigQuery request failed'
  const message = upstream.toString().split('\n')[0]!.slice(0, 300)
  const code = apiError?.code || statusCode
  if (code === 401) {
    return { statusCode: 400, statusMessage: 'BigQuery rejected the credentials — check the service-account JSON key' }
  }
  if (code === 403) {
    return {
      statusCode: 400,
      statusMessage: `The service account lacks BigQuery access (grant roles/bigquery.dataViewer + jobUser): ${message}`
    }
  }
  if (code >= 400 && code < 500) return { statusCode: 400, statusMessage: message }
  return { statusCode: 502, statusMessage: message }
}
