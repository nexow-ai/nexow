// Invocation tokens for widget app backends.
//
// Nitro mints one per invocation and puts it in the `x-wa-token` header of the
// internal Request it hands the engine; the prelude forwards it verbatim on every
// `_wa/*` call back to Nitro, which verifies it and acts under the deployer's
// account within the budget it carries. It is the ONLY credential a user Worker
// holds, so it is short-lived (≤ 60 s, enforced at mint AND verify), bound to one
// deployment + trigger + name, and signed with a key the Worker never sees.
//
// Format: `base64url(JSON payload) . base64url(HMAC-SHA256)`. The MAC key is
// SHA-256(NUXT_WIDGET_APPS_SIGNING_KEY) so the operator can supply any strong
// random string (the secretBox.ts convention). Verification goes through
// `crypto.subtle.verify`, which is constant-time — never compare MACs with `===`.
//
// The pure functions take the key material explicitly so tests need no Nuxt;
// `signingKeyMaterial(event)` is the one place that knows where the key lives.

import type { H3Event } from 'h3'
import { readEventEnv } from '../runtimeEnv'

/** Longest a token may be valid for. A backend run is at most 60 s (job `timeoutMs`
 *  cap), so a longer-lived token would only ever outlive its run. */
export const INVOCATION_TTL_MS = 60_000

export type InvocationTrigger = 'job' | 'api' | 'event' | 'tool' | 'test' | 'glance'
export type InvocationRole = 'anon' | 'user' | 'member' | 'admin' | 'owner'

export interface InvocationBudget {
  /** Nexow (`_wa/*`) calls this invocation may make. */
  calls: number
  /** Whether `ctx.ai.*` is available on this invocation (0 = no). */
  ai: 0 | 1
  /** Nesting depth: an AI agent's tool call re-mints with depth+1; refused at 2. */
  depth: number
}

export interface InvocationPayload {
  v: 1
  /** deployment id */
  d: string
  /** trigger kind */
  t: InvocationTrigger
  /** handler name (route / job / event / tool) */
  n: string
  /** caller user id, null for jobs and anonymous api calls */
  c: string | null
  /** caller role relative to the app */
  r: InvocationRole
  /** expiry, ms since epoch; ≤ mint time + INVOCATION_TTL_MS */
  exp: number
  /** token id (jti) — the per-invocation call counter is keyed on it */
  j: string
  b: InvocationBudget
}

export type InvocationVerifyFailure = 'malformed' | 'signature' | 'expired' | 'payload'

export type InvocationVerifyResult =
  | { ok: true; payload: InvocationPayload }
  | { ok: false; reason: InvocationVerifyFailure }

const TRIGGERS: ReadonlySet<string> = new Set<InvocationTrigger>(['job', 'api', 'event', 'tool', 'test', 'glance'])
const ROLES: ReadonlySet<string> = new Set<InvocationRole>(['anon', 'user', 'member', 'admin', 'owner'])

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toBase64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

let cachedKey: CryptoKey | null = null
let cachedFrom: string | null = null

async function hmacKey(material: string): Promise<CryptoKey> {
  if (!material) throw new Error('widget apps signing key is not configured (set NUXT_WIDGET_APPS_SIGNING_KEY)')
  if (cachedKey && cachedFrom === material) return cachedKey
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(material))
  cachedKey = await crypto.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  cachedFrom = material
  return cachedKey
}

/** Structural check of a decoded payload. Strict on purpose: a token that parses
 *  but carries an unexpected shape is a forgery attempt or a version drift, and
 *  either must fail closed rather than reach the grant checks half-formed. */
export function isInvocationPayload(value: unknown): value is InvocationPayload {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  const b = p.b as Record<string, unknown> | undefined
  return (
    p.v === 1 &&
    typeof p.d === 'string' && p.d.length > 0 &&
    typeof p.t === 'string' && TRIGGERS.has(p.t) &&
    typeof p.n === 'string' &&
    (p.c === null || (typeof p.c === 'string' && p.c.length > 0)) &&
    typeof p.r === 'string' && ROLES.has(p.r) &&
    typeof p.exp === 'number' && Number.isFinite(p.exp) &&
    typeof p.j === 'string' && p.j.length > 0 &&
    !!b && typeof b === 'object' &&
    typeof b.calls === 'number' && Number.isInteger(b.calls) && b.calls >= 0 &&
    (b.ai === 0 || b.ai === 1) &&
    typeof b.depth === 'number' && Number.isInteger(b.depth) && b.depth >= 0
  )
}

/** The expiry a freshly minted token should carry. */
export function invocationExpiry(now = Date.now()): number {
  return now + INVOCATION_TTL_MS
}

/** A fresh token id. */
export function invocationId(): string {
  return crypto.randomUUID()
}

/**
 * Sign a payload. Throws when the payload is malformed or its `exp` is further out
 * than `now + INVOCATION_TTL_MS` — the TTL is a property of the scheme, not a
 * caller's choice, so an over-long expiry is a bug at the mint site.
 */
export async function mintInvocationToken(payload: InvocationPayload, keyMaterial: string, now = Date.now()): Promise<string> {
  if (!isInvocationPayload(payload)) throw new Error('invocation payload is malformed')
  if (payload.exp > now + INVOCATION_TTL_MS) {
    throw new Error(`invocation token exp exceeds the ${INVOCATION_TTL_MS / 1000} s TTL`)
  }
  if (payload.exp <= now) throw new Error('invocation token would already be expired')
  const key = await hmacKey(keyMaterial)
  const head = toBase64Url(encoder.encode(JSON.stringify(payload)))
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(head))
  return `${head}.${toBase64Url(new Uint8Array(sig))}`
}

/**
 * Verify a token: signature first (constant-time, over the encoded head), then
 * expiry, then shape. A wrong key, a bit flipped anywhere, or a token older than
 * its `exp` all come back `{ ok: false }` with a reason for the route's log line —
 * callers answer the same 401 for every reason.
 */
export async function verifyInvocationToken(token: string, keyMaterial: string, now = Date.now()): Promise<InvocationVerifyResult> {
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' }
  const dot = token.indexOf('.')
  if (dot <= 0 || token.indexOf('.', dot + 1) !== -1) return { ok: false, reason: 'malformed' }
  const head = token.slice(0, dot)
  const sig = fromBase64Url(token.slice(dot + 1))
  if (!sig || sig.length !== 32) return { ok: false, reason: 'malformed' }
  const key = await hmacKey(keyMaterial)
  const valid = await crypto.subtle.verify('HMAC', key, sig as BufferSource, encoder.encode(head))
  if (!valid) return { ok: false, reason: 'signature' }
  const raw = fromBase64Url(head)
  if (!raw) return { ok: false, reason: 'malformed' }
  let payload: unknown
  try {
    payload = JSON.parse(decoder.decode(raw))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!isInvocationPayload(payload)) return { ok: false, reason: 'payload' }
  // A token minted with a too-distant exp cannot exist (mint refuses it), so one
  // that claims it was forged with a real key — treat it as expired-by-policy.
  if (payload.exp <= now || payload.exp > now + INVOCATION_TTL_MS) return { ok: false, reason: 'expired' }
  return { ok: true, payload }
}

/**
 * Where the signing key lives, in the secretBox.ts order: the request-scoped
 * Cloudflare binding first (wrangler secrets are NOT mirrored onto process.env),
 * then runtimeConfig (`widgetAppsSigningKey`, for tasks and the Nuxt env mapping),
 * then process.env for dev and tests. Returns '' when unset; callers fail closed.
 */
export function signingKeyMaterial(event?: H3Event): string {
  if (event) {
    const fromCf = readEventEnv(event, 'NUXT_WIDGET_APPS_SIGNING_KEY')
    if (fromCf) return fromCf
  }
  let fromConfig = ''
  try {
    const rc = event ? useRuntimeConfig(event) : useRuntimeConfig()
    fromConfig = (rc as unknown as { widgetAppsSigningKey?: string }).widgetAppsSigningKey || ''
  } catch {
    // useRuntimeConfig is unavailable outside a Nitro/Nuxt context (node tests)
  }
  return fromConfig || process.env.NUXT_WIDGET_APPS_SIGNING_KEY || ''
}
