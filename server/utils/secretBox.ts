// Authenticated encryption for broker credentials stored server-side (Tier-2
// "cloud brokers"). This is the one place the local-first invariant bends: to run
// a bot tab-less, the executor needs the user's broker token, so we persist
// it — but only as AES-GCM ciphertext, with the key held in an env secret
// (NUXT_SECRETS_KEY), never in the database. A DB breach yields only ciphertext.
//
// WebCrypto (crypto.subtle) is available on both Cloudflare Workers and Node 18+.
// The 256-bit key is SHA-256(secret material) so the operator can supply any strong
// random string. Never log plaintext or the key.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'

const ALGO = 'AES-GCM'
const IV_BYTES = 12

let cachedKey: CryptoKey | null = null
let cachedFrom: string | null = null

/** The configured secret material. On Cloudflare Workers, wrangler secrets live in
 *  the request-scoped binding (event.context.cloudflare.env) and are NOT mirrored
 *  onto process.env — read that first. Then runtimeConfig (tasks / Nuxt env mapping),
 *  then process.env for dev/tests. */
function secretMaterial(event?: H3Event): string {
  if (event) {
    const fromCf = readEventEnv(event, 'NUXT_SECRETS_KEY')
    if (fromCf) return fromCf
  }
  let fromConfig = ''
  try {
    const rc = event ? useRuntimeConfig(event) : useRuntimeConfig()
    fromConfig = ((rc as unknown as { secretsKey?: string }).secretsKey) || ''
  } catch {
    // useRuntimeConfig is unavailable outside a Nitro/Nuxt context (e.g. node tests)
  }
  return fromConfig || process.env.NUXT_SECRETS_KEY || ''
}

/** Whether cloud credential storage is available (the env key is set). Routes gate
 *  on this and fail closed (503) when it isn't configured. */
export function cloudSecretsConfigured(event?: H3Event): boolean {
  return secretMaterial(event).length > 0
}

async function getKey(event?: H3Event): Promise<CryptoKey> {
  const material = secretMaterial(event)
  if (!material) throw new Error('Cloud credentials are not configured (set NUXT_SECRETS_KEY)')
  if (cachedKey && cachedFrom === material) return cachedKey
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material))
  cachedKey = await crypto.subtle.importKey('raw', digest, ALGO, false, ['encrypt', 'decrypt'])
  cachedFrom = material
  return cachedKey
}

/** Domain separator, versioned so the fingerprint scheme can change without being
 *  mistaken for a key change. */
const FINGERPRINT_DOMAIN = 'nexow:vault-key-fingerprint:v1'
const FINGERPRINT_HEX_CHARS = 8

let cachedFingerprint: string | null = null
let cachedFingerprintFrom: string | null = null

/**
 * A short, NON-SECRET identifier for the configured key — "which key", never "what
 * key". Two deployments pointed at the same Supabase project but configured with
 * different NUXT_SECRETS_KEY material produce rows only one of them can read, and
 * AES-GCM reports that as an auth-tag failure indistinguishable from corruption.
 * Stamping this on every row (and serving it from /api/vault/health) turns that
 * silent, misattributed failure into a two-value comparison.
 *
 * Safe to expose: SHA-256 over a domain separator plus the DERIVED digest (not the
 * material), truncated to 32 bits — enough to tell keys apart, far too little to
 * work backwards from. Returns '' when no key is configured.
 */
export async function keyFingerprint(event?: H3Event): Promise<string> {
  const material = secretMaterial(event)
  if (!material) return ''
  if (cachedFingerprint && cachedFingerprintFrom === material) return cachedFingerprint
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material))
  const outer = await crypto.subtle.digest(
    'SHA-256',
    new Uint8Array([...new TextEncoder().encode(FINGERPRINT_DOMAIN), ...new Uint8Array(digest)]) as BufferSource
  )
  cachedFingerprint = [...new Uint8Array(outer)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, FINGERPRINT_HEX_CHARS)
  cachedFingerprintFrom = material
  return cachedFingerprint
}

/**
 * HMAC-SHA256 of `message`, base64url, under a key derived for one `purpose`, so a
 * signature made for one feature can never be replayed against another and this never
 * shares key material with the AES key above. Throws when no key is configured: callers
 * fail closed.
 */
export async function hmacWithSecretsKey(purpose: string, message: string, event?: H3Event): Promise<string> {
  const material = secretMaterial(event)
  if (!material) throw new Error('Signing is not configured (set NUXT_SECRETS_KEY)')
  const encoder = new TextEncoder()
  const hmac = { name: 'HMAC', hash: 'SHA-256' }
  const root = await crypto.subtle.importKey('raw', encoder.encode(material), hmac, false, ['sign'])
  const derived = await crypto.subtle.sign('HMAC', root, encoder.encode(`nexow:hmac:${purpose}`))
  const key = await crypto.subtle.importKey('raw', derived, hmac, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
  return toB64(signature).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function toB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Encrypt a plaintext string. Returns base64 ciphertext + a fresh random IV. */
export async function encryptSecret(plaintext: string, event?: H3Event): Promise<{ ciphertext: string; iv: string }> {
  const key = await getKey(event)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = new TextEncoder().encode(plaintext)
  const buf = await crypto.subtle.encrypt({ name: ALGO, iv: iv as BufferSource }, key, data as BufferSource)
  return { ciphertext: toB64(new Uint8Array(buf)), iv: toB64(iv) }
}

/** Decrypt what encryptSecret produced. Throws if the ciphertext/IV/key don't
 *  match (GCM auth tag failure) — callers treat that as an unusable credential. */
export async function decryptSecret(ciphertext: string, iv: string, event?: H3Event): Promise<string> {
  const key = await getKey(event)
  const buf = await crypto.subtle.decrypt(
    { name: ALGO, iv: fromB64(iv) as BufferSource },
    key,
    fromB64(ciphertext) as BufferSource
  )
  return new TextDecoder().decode(buf)
}
