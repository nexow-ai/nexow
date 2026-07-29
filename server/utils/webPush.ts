// Web Push: VAPID auth (RFC 8292) + payload encryption (RFC 8291), hand-rolled
// on WebCrypto.
//
// WHY NOT THE `web-push` PACKAGE. It is built on Node's `crypto` (createECDH,
// createSign) and this app deploys to Cloudflare Workers, where those don't
// exist. Every primitive the spec needs — ECDH P-256, HKDF-via-HMAC, AES-128-GCM,
// ECDSA signing — is in WebCrypto and works identically on Workers, Node and in
// Vitest, so the encoding is what's left to write. That is the same call already
// made for the Rithmic protobuf codec and Kalshi's RSA-PSS signing.
//
// The two halves are independent and easy to confuse, so, plainly:
//
//   VAPID  — proves to the PUSH SERVICE (FCM/Mozilla/Apple) who is sending. A
//            JWT signed with our server's P-256 key, sent in `Authorization`.
//            The matching public key is also what the browser subscribes with;
//            change it and every existing subscription is invalidated.
//
//   aes128gcm — hides the payload from the PUSH SERVICE. Encrypted to the
//            browser's own key (p256dh) + shared secret (auth) from the
//            subscription. The service relays ciphertext it cannot read; the
//            service worker decrypts it. This is why a push payload never needs
//            to be sanitised for the relay — but see redaction in pushSender.ts,
//            because a notification still lands on a LOCK SCREEN.
//
// Everything below is pure except sendWebPush(), which does the one fetch.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'

/** How long the push service should hold an undelivered message. 12h: a market
 *  alert that arrives a day late is noise, but a phone that was off overnight
 *  should still get it. */
const DEFAULT_TTL_SECONDS = 12 * 60 * 60

/** VAPID JWTs must be short-lived; the spec caps it at 24h. */
const JWT_LIFETIME_SECONDS = 12 * 60 * 60

/** aes128gcm record size. One record is enough — payloads here are < 4 KB, and
 *  the browser rejects anything over ~4 KB anyway. */
const RECORD_SIZE = 4096

/** Push services reject oversized payloads outright; fail early with a clear
 *  message instead of eating a 413 per subscription. */
export const MAX_PAYLOAD_BYTES = 3800

export interface PushSubscriptionKeys {
  endpoint: string
  p256dh: string
  auth: string
}

export interface VapidKeys {
  publicKey: string
  privateKey: string
  /** `mailto:` or `https:` contact, per RFC 8292 §2.1. */
  subject: string
}

export interface PushSendResult {
  ok: boolean
  status: number
  /** True when the endpoint is permanently gone (404/410) and the row should be
   *  deleted rather than retried. */
  expired: boolean
  error?: string
}

// ── base64url ────────────────────────────────────────────────────────────────

export function b64urlEncode(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(input: string): Uint8Array {
  const s = input.replace(/-/g, '+').replace(/_/g, '/')
  // atob wants canonical padding; subscription keys arrive stripped.
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const utf8 = (s: string) => new TextEncoder().encode(s)

// ── VAPID ────────────────────────────────────────────────────────────────────

/**
 * Read the server's VAPID keypair. Absent keys are NOT an error here — push is
 * an optional deployment feature, and every caller degrades to "no push" rather
 * than failing the request it is attached to (a bot run must not fail because
 * the operator hasn't set up push).
 *
 * Generate a pair with `bun run scripts/generate-vapid-keys.mjs`.
 */
export function readVapidKeys(event?: H3Event): VapidKeys | null {
  // The event is optional because the bot and agent sweeps are Nitro TASKS with
  // no request — there, runtimeConfig is the only source (which is also the
  // reliable one on Workers, where process.env is empty).
  const config = useRuntimeConfig(event) as unknown as {
    vapid?: { publicKey?: string, privateKey?: string, subject?: string }
    public: { vapid?: { publicKey?: string } }
  }
  const env = (name: string) => (event ? readEventEnv(event, name) : process.env[name] || undefined)

  const publicKey = env('VAPID_PUBLIC_KEY') ?? config.vapid?.publicKey ?? config.public.vapid?.publicKey ?? ''
  const privateKey = env('VAPID_PRIVATE_KEY') ?? config.vapid?.privateKey ?? ''
  if (!publicKey || !privateKey) return null
  const subject = env('VAPID_SUBJECT') ?? config.vapid?.subject ?? 'mailto:support@nexow.ai'
  return { publicKey, privateKey, subject }
}

/**
 * Import the VAPID private key for ECDSA signing.
 *
 * The standard interchange format (what every generator emits, including ours)
 * is the raw 32-byte private scalar as base64url — which WebCrypto cannot import
 * directly. It CAN import a JWK, and a P-256 JWK is exactly the scalar plus the
 * public point's coordinates, both of which we have: the public key is the
 * uncompressed point 0x04 || x(32) || y(32).
 */
async function importVapidPrivateKey(keys: VapidKeys): Promise<CryptoKey> {
  const pub = b64urlDecode(keys.publicKey)
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('VAPID public key must be a 65-byte uncompressed P-256 point')
  }
  const d = b64urlDecode(keys.privateKey)
  if (d.length !== 32) throw new Error('VAPID private key must be a 32-byte scalar')

  return crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: b64urlEncode(pub.slice(1, 33)),
      y: b64urlEncode(pub.slice(33, 65)),
      d: b64urlEncode(d),
      ext: true
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  )
}

/** The `aud` claim is the endpoint's ORIGIN, not the full URL. */
export function pushAudience(endpoint: string): string {
  return new URL(endpoint).origin
}

/**
 * Build the `Authorization: vapid t=<jwt>, k=<pubkey>` header for one endpoint.
 * `nowSeconds` is injectable so the JWT is testable without freezing the clock.
 */
export async function vapidAuthHeader(
  keys: VapidKeys,
  endpoint: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<string> {
  const header = b64urlEncode(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = b64urlEncode(utf8(JSON.stringify({
    aud: pushAudience(endpoint),
    exp: nowSeconds + JWT_LIFETIME_SECONDS,
    sub: keys.subject
  })))
  const signingInput = `${header}.${payload}`

  const key = await importVapidPrivateKey(keys)
  // WebCrypto emits the raw r||s pair ES256 wants — no DER unwrapping needed.
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    utf8(signingInput)
  )
  const jwt = `${signingInput}.${b64urlEncode(new Uint8Array(sig))}`
  return `vapid t=${jwt}, k=${keys.publicKey}`
}

// ── aes128gcm payload encryption (RFC 8291) ──────────────────────────────────

/** HKDF-Expand with a single 0x01 block, which is all the spec ever needs
 *  (every output here is ≤ 32 bytes). */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const saltKey = await crypto.subtle.importKey('raw', salt as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const prk = new Uint8Array(await crypto.subtle.sign('HMAC', saltKey, ikm as BufferSource))
  const prkKey = await crypto.subtle.importKey('raw', prk as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const out = new Uint8Array(await crypto.subtle.sign('HMAC', prkKey, concat(info, new Uint8Array([1])) as BufferSource))
  return out.slice(0, length)
}

/**
 * Encrypt `payload` for one subscription, producing the exact body bytes the
 * push service relays.
 *
 * Wire format (RFC 8188 §2.1):
 *   salt(16) | record_size(4, BE) | key_id_len(1) | server_public_key(65) | ciphertext
 *
 * `salt` and `serverKeys` are injectable ONLY so the known-answer test from
 * RFC 8291 §5 can be reproduced; production always generates both fresh.
 */
export async function encryptPushPayload(
  sub: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>,
  payload: string,
  opts: { salt?: Uint8Array, serverKeys?: CryptoKeyPair } = {}
): Promise<Uint8Array> {
  const uaPublicRaw = b64urlDecode(sub.p256dh)
  const authSecret = b64urlDecode(sub.auth)
  if (uaPublicRaw.length !== 65 || uaPublicRaw[0] !== 0x04) {
    throw new Error('Subscription p256dh must be a 65-byte uncompressed P-256 point')
  }

  const serverKeys = opts.serverKeys ?? await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  ) as CryptoKeyPair
  const serverPublicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeys.publicKey))

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicRaw as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, serverKeys.privateKey, 256)
  )

  // Step 1 (RFC 8291 §3.3): mix the ECDH secret with the subscription's auth
  // secret. The key_info binds BOTH public keys, which is what stops a push
  // service from swapping in its own ephemeral key.
  const keyInfo = concat(utf8('WebPush: info\0'), uaPublicRaw, serverPublicRaw)
  const ikm = await hkdf(authSecret, sharedSecret, keyInfo, 32)

  // Step 2 (RFC 8188 §2.2): derive the content encryption key and nonce.
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12)

  // 0x02 is the last-record delimiter (0x01 would mean "more records follow").
  const plaintext = concat(utf8(payload), new Uint8Array([2]))
  const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, { name: 'AES-GCM' }, false, ['encrypt'])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 }, aesKey, plaintext as BufferSource)
  )

  const header = new Uint8Array(5)
  new DataView(header.buffer).setUint32(0, RECORD_SIZE, false)
  header[4] = serverPublicRaw.length
  return concat(salt, header, serverPublicRaw, ciphertext)
}

// ── send ─────────────────────────────────────────────────────────────────────

/**
 * Deliver one notification. Never throws: a push failure must not take down the
 * bot run, DM insert or webhook that triggered it, so every outcome — including
 * a network error — comes back as a result the caller can record.
 */
export async function sendWebPush(
  keys: VapidKeys,
  sub: PushSubscriptionKeys,
  payload: string,
  opts: { ttlSeconds?: number, urgency?: 'very-low' | 'low' | 'normal' | 'high' } = {}
): Promise<PushSendResult> {
  const bytes = utf8(payload)
  if (bytes.length > MAX_PAYLOAD_BYTES) {
    return { ok: false, status: 0, expired: false, error: `Payload too large (${bytes.length} bytes)` }
  }

  try {
    const body = await encryptPushPayload(sub, payload)
    const auth = await vapidAuthHeader(keys, sub.endpoint)
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: auth,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': String(opts.ttlSeconds ?? DEFAULT_TTL_SECONDS),
        'Urgency': opts.urgency ?? 'normal'
      },
      body: body as BodyInit
    })

    // 404/410 is the push service saying this endpoint is gone for good — the
    // browser dropped the subscription (uninstall, cleared site data). The only
    // correct response is to delete our row; retrying is guaranteed to fail.
    const expired = res.status === 404 || res.status === 410
    if (res.ok) return { ok: true, status: res.status, expired: false }
    return {
      ok: false,
      status: res.status,
      expired,
      error: `Push service returned ${res.status}`
    }
  } catch (e) {
    return {
      ok: false,
      status: 0,
      expired: false,
      error: e instanceof Error ? e.message : String(e)
    }
  }
}
