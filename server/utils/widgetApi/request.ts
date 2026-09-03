// Turning an HTTP request into a validated call, and a caller into an identity.
//
// Split out of the route so the two decisions that matter most — WHO is asking,
// and WHAT they are allowed to have asked — are unit-testable without an H3
// event or a database, and so neither can be quietly reordered. The route's job
// is then plumbing: rate limits, cache, headers.
//
// The ordering is load-bearing and matches server/utils/widgetDataFeed.ts:
// inputs are coerced and enum-checked BEFORE any credential is touched, so a
// request that names a parameter the author never published cannot reach a
// venue call, let alone a decryption.

import { createHash } from 'node:crypto'
import type { WidgetApiParam } from '~/widgets/apiSpec'

/** `nxw_` + 43 url-safe base64 characters (32 bytes). The prefix is what makes
 *  a leaked token greppable in a repository scan, which is the whole reason
 *  every provider's tokens carry one. */
export const API_TOKEN_PREFIX = 'nxw_'
const TOKEN_RE = /^nxw_[A-Za-z0-9_-]{20,64}$/

export class ApiRequestError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'ApiRequestError'
    this.statusCode = statusCode
  }
}

/**
 * The bearer credential on a request, classified.
 *
 * A widget API token and a Supabase access token both arrive as
 * `Authorization: Bearer …`, and they authenticate through completely different
 * paths — one a hashed row in widget_api_tokens, the other GoTrue. Telling them
 * apart by PREFIX rather than by trying each in turn matters: "try it as a
 * token, then try it as a JWT" makes every failed API-token attempt a GoTrue
 * round trip an attacker can drive.
 */
export type BearerKind =
  | { kind: 'token'; token: string }
  | { kind: 'jwt' }
  | { kind: 'none' }

export function classifyBearer(header: string | undefined | null): BearerKind {
  if (!header) return { kind: 'none' }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) return { kind: 'none' }
  const value = match[1]!.trim()
  if (value.startsWith(API_TOKEN_PREFIX)) {
    // A malformed nxw_ token is NOT fallen back to as a JWT: it was clearly
    // meant to be an API token, and treating it as a session would produce a
    // confusing "signed out" instead of "bad token".
    if (!TOKEN_RE.test(value)) throw new ApiRequestError('That API token is not valid', 401)
    return { kind: 'token', token: value }
  }
  return { kind: 'jwt' }
}

/** hex(sha256(token)) — what widget_api_tokens stores, and the only form of a
 *  token that ever reaches the database. */
export function hashApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Mint a new token. Returns the plaintext (shown once) and what to store. */
export function mintApiToken(randomBytes: Uint8Array): { token: string; hash: string; prefix: string } {
  // base64url without padding: url-safe, copy-pasteable, no shell-quoting traps.
  let binary = ''
  for (const byte of randomBytes) binary += String.fromCharCode(byte)
  const body = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const token = `${API_TOKEN_PREFIX}${body}`
  return { token, hash: hashApiToken(token), prefix: token.slice(0, 12) }
}

// ─────────────────────────────────────────────────────────────────────────────
// Input coercion.
// ─────────────────────────────────────────────────────────────────────────────

export type ApiInputValue = string | number | boolean

/**
 * Coerce and validate one declared parameter against a raw request value.
 *
 * Query strings carry only strings, so `type` is a coercion instruction as much
 * as a check. A value that will not coerce is an error, never a default: an
 * endpoint that silently reads `limit=abc` as 100 is an endpoint whose answer
 * does not match the question.
 */
function coerceParam(param: WidgetApiParam, raw: unknown): ApiInputValue {
  // Nitro gives a repeated query key as an array; a declared parameter takes one
  // value, and quietly using the first would make `?a=1&a=2` mean something the
  // caller did not write.
  if (Array.isArray(raw)) {
    throw new ApiRequestError(`'${param.name}' was given more than once`)
  }

  let value: ApiInputValue
  switch (param.type) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
      if (!Number.isFinite(n)) throw new ApiRequestError(`'${param.name}' must be a number`)
      value = n
      break
    }
    case 'boolean': {
      if (typeof raw === 'boolean') { value = raw; break }
      const s = String(raw).trim().toLowerCase()
      // A query string has no booleans. `?live` with no value is the idiomatic
      // "true", and is accepted as one.
      if (s === 'true' || s === '1' || s === '') { value = true; break }
      if (s === 'false' || s === '0') { value = false; break }
      throw new ApiRequestError(`'${param.name}' must be true or false`)
    }
    case 'string': {
      if (raw !== null && typeof raw === 'object') {
        throw new ApiRequestError(`'${param.name}' must be text`)
      }
      value = String(raw)
      // A JSON body can carry a genuinely huge string, and a query string can
      // carry a long one; either would then be spent as a venue parameter or
      // stored as a record. The declared cap, or the global one.
      const max = param.maxLength ?? 4096
      if (value.length > max) {
        throw new ApiRequestError(`'${param.name}' is longer than ${max} characters`)
      }
      break
    }
  }

  if (param.enum?.length) {
    // Compared as STRINGS, exactly as matchParams does and for the same reason:
    // a query string cannot preserve `5` vs `'5'`, so an enum that compared by
    // identity would accept a value from a JSON body and reject the same value
    // from a URL.
    const ok = param.enum.some((allowed) => String(allowed) === String(value))
    if (!ok) {
      // The accepted values ARE listed. They are published in widget_api_info
      // and rendered in the console, so they are not a secret — and an error
      // that does not say what was expected is a bad error.
      throw new ApiRequestError(
        `'${param.name}' must be one of: ${param.enum.map(String).join(', ')}`
      )
    }
  }

  return value
}

/**
 * Build the `input` map for an endpoint from its declared parameters.
 *
 * Rules, all of them refusals:
 *   * a required parameter that is absent is an error;
 *   * an absent optional parameter with a default takes it, and one without is
 *     simply not in the map — a ref to it then fails loudly in the evaluator
 *     rather than resolving to undefined;
 *   * an UNDECLARED key is an error, not ignored. Ignoring it is how a caller
 *     ends up believing they filtered something.
 */
export function buildInput(
  params: readonly WidgetApiParam[] | undefined,
  raw: Record<string, unknown>,
  from: 'query' | 'body'
): Record<string, ApiInputValue> {
  const declared = params ?? []
  const byName = new Map(declared.map((p) => [p.name, p]))

  const where = from === 'body' ? 'in the request body' : 'in the query string'
  for (const key of Object.keys(raw)) {
    if (!byName.has(key)) {
      throw new ApiRequestError(`'${key}' ${where} is not a parameter of this endpoint`)
    }
  }

  const out: Record<string, ApiInputValue> = {}
  for (const param of declared) {
    const present = Object.prototype.hasOwnProperty.call(raw, param.name)
      && raw[param.name] !== undefined
      && raw[param.name] !== null
    if (!present) {
      if (param.required) throw new ApiRequestError(`'${param.name}' is required`)
      if (param.default !== undefined) out[param.name] = param.default
      continue
    }
    out[param.name] = coerceParam(param, raw[param.name])
  }
  return out
}

/**
 * Canonical cache key for one call's inputs.
 *
 * Same spelling as paramKey in app/widgets/dataSignature.ts — sorted, string
 * values — so the two families of endpoint cache the same way and a reader of
 * either table sees the same format.
 */
export function inputKey(input: Record<string, ApiInputValue>): string {
  return Object.entries(input)
    .map(([k, v]) => [k, String(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
}
