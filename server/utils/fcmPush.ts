// Push to a native app install, through Firebase Cloud Messaging.
//
// WHY FCM FOR BOTH PLATFORMS. The mobile app is one Flutter codebase on iOS and
// Android. Talking to APNs directly would mean a second credential (a .p8 key),
// a second JWT dialect, a second error vocabulary and a second set of retry
// rules — for the one platform whose SDK already speaks FCM. FCM v1 delivers to
// iOS through APNs on our behalf, so this file is the whole native transport.
//
// HOW IT DIFFERS FROM WEB PUSH, which sits next door in webPush.ts:
//
//   * Web Push encrypts the payload TO THE DEVICE's keys and posts it to a URL
//     the browser handed over. The push service never sees the contents.
//   * FCM authenticates US to Google with a service account, and Google
//     composes the notification for the device. There are no per-device keys,
//     and the payload is readable by the platform. So the same rule the payload
//     contract already states — a notification is lock-screen text, never a
//     secret — is load-bearing here rather than merely prudent.
//
// Push stays OPTIONAL: with no service account configured, readFcmCredentials
// returns null and native rows are skipped exactly as web rows are without
// VAPID keys. That is the state of every dev machine.

import type { H3Event } from 'h3'
import { b64urlEncode, type PushSendResult } from './webPush'
import { readEventEnv } from './runtimeEnv'
import type { PushPayload } from '~/native/pushContract'

export interface FcmCredentials {
  projectId: string
  clientEmail: string
  /** PEM PKCS#8, as the service-account JSON carries it. */
  privateKey: string
}

/** How long an access token is asked for. Google caps it at an hour. */
const TOKEN_TTL_SECONDS = 3600

/** Refresh this long before expiry, so a send never races the clock. */
const TOKEN_SKEW_SECONDS = 120

/**
 * The service account this deployment pushes as.
 *
 * Read the same way the VAPID keys are: environment first (the reliable source
 * on Workers, where process.env is empty and secrets are bindings), then
 * runtimeConfig. The private key is accepted with literal `\n` escapes because
 * that is how a PEM survives most secret stores.
 */
export function readFcmCredentials(event?: H3Event): FcmCredentials | null {
  const config = useRuntimeConfig(event) as unknown as {
    fcm?: { projectId?: string, clientEmail?: string, privateKey?: string }
  }
  const env = (name: string) => (event ? readEventEnv(event, name) : process.env[name] || undefined)

  const projectId = env('FCM_PROJECT_ID') ?? config.fcm?.projectId ?? ''
  const clientEmail = env('FCM_CLIENT_EMAIL') ?? config.fcm?.clientEmail ?? ''
  const rawKey = env('FCM_PRIVATE_KEY') ?? config.fcm?.privateKey ?? ''
  if (!projectId || !clientEmail || !rawKey) return null

  return { projectId, clientEmail, privateKey: rawKey.replace(/\\n/g, '\n') }
}

// ── access tokens ────────────────────────────────────────────────────────────

interface CachedToken {
  token: string
  /** unix seconds. */
  expiresAt: number
}

/**
 * One cached token per service account, for this isolate.
 *
 * A fan-out to five devices must not mint five tokens: each costs a round trip
 * to Google and an RSA signature, and Google rate-limits the exchange. The
 * cache is per isolate and simply refills after a cold start, which is correct
 * without any invalidation to get wrong.
 */
const tokenCache = new Map<string, CachedToken>()

async function accessToken(creds: FcmCredentials): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const cached = tokenCache.get(creds.clientEmail)
  if (cached && cached.expiresAt - TOKEN_SKEW_SECONDS > now) return cached.token

  const claims = {
    iss: creds.clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  }
  const header = { alg: 'RS256', typ: 'JWT' }
  const signingInput = `${b64urlJson(header)}.${b64urlJson(claims)}`
  const signature = await signRs256(creds.privateKey, signingInput)

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${signingInput}.${signature}`
    })
  })

  if (!res.ok) {
    throw new Error(`FCM token exchange failed (${res.status})`)
  }
  const body = (await res.json()) as { access_token?: string, expires_in?: number }
  if (!body.access_token) throw new Error('FCM token exchange returned no token')

  tokenCache.set(creds.clientEmail, {
    token: body.access_token,
    expiresAt: now + (body.expires_in ?? TOKEN_TTL_SECONDS)
  })
  return body.access_token
}

function b64urlJson(value: unknown): string {
  return b64urlEncode(new TextEncoder().encode(JSON.stringify(value)))
}

/** Sign with the service account's RSA key. Web Crypto, so this runs on Workers. */
async function signRs256(pem: string, input: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes(pem) as BufferSource,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(input) as BufferSource
  )
  return b64urlEncode(new Uint8Array(signature))
}

/** The DER bytes inside a PEM block. */
function pkcs8Bytes(pem: string): Uint8Array {
  const base64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

// ── sending ──────────────────────────────────────────────────────────────────

/**
 * FCM's own words for "this token is gone": the app was uninstalled, the data
 * cleared, or the token rotated. The row is deleted rather than retried — the
 * same treatment Web Push's 404/410 gets.
 */
const GONE_STATUSES = new Set(['UNREGISTERED', 'NOT_FOUND'])

/**
 * Deliver one notification to one registration token.
 *
 * Mirrors sendWebPush's contract exactly — never throws, and reports `expired`
 * for a token the sender should stop keeping — so pushSender's fan-out and
 * reaping do not have to know which transport answered.
 */
export async function sendFcmPush(
  creds: FcmCredentials,
  sub: { endpoint: string, platform?: string | null },
  payload: PushPayload
): Promise<PushSendResult> {
  let token: string
  try {
    token = await accessToken(creds)
  } catch (error) {
    // A credential problem is OURS, not the device's: never expire a row over it.
    return { ok: false, status: 0, expired: false, error: (error as Error).message }
  }

  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${creds.projectId}/messages:send`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ message: fcmMessage(sub.endpoint, payload) })
      }
    )

    if (res.ok) return { ok: true, status: res.status, expired: false }

    const detail = await res.text().catch(() => '')
    return {
      ok: false,
      status: res.status,
      expired: isGone(res.status, detail),
      error: detail.slice(0, 300)
    }
  } catch (error) {
    return { ok: false, status: 0, expired: false, error: (error as Error).message }
  }
}

/**
 * Whether FCM is telling us the token is dead rather than the request wrong.
 *
 * 404 is unambiguous. A 400 is not: it covers a malformed message — our bug,
 * and deleting the row would hide it — so only the token-specific error status
 * inside the body counts.
 */
function isGone(status: number, body: string): boolean {
  if (status === 404) return true
  if (status !== 400 && status !== 403) return false
  return [...GONE_STATUSES].some((code) => body.includes(code))
}

/** The payload contract, in FCM v1's shape. */
function fcmMessage(token: string, payload: PushPayload): Record<string, unknown> {
  // FCM data values must be strings; the contract allows scalars.
  const data: Record<string, string> = {}
  for (const [key, value] of Object.entries(payload.data ?? {})) {
    data[key] = String(value)
  }
  data.topic = payload.topic
  if (payload.url) data.url = payload.url
  if (payload.at) data.at = String(payload.at)

  return {
    token,
    notification: {
      title: payload.title,
      ...(payload.body ? { body: payload.body } : {})
    },
    data,
    android: {
      // Matches the web's collapse behaviour: a bot firing every minute leaves
      // one entry on the lock screen, not sixty.
      ...(payload.tag ? { collapse_key: payload.tag } : {}),
      notification: {
        ...(payload.tag ? { tag: payload.tag } : {}),
        // The app decides what to do with the tap; the payload carries where.
        click_action: 'FLUTTER_NOTIFICATION_CLICK'
      }
    },
    apns: {
      headers: {
        // APNs' own collapse id, same intent as collapse_key.
        ...(payload.tag ? { 'apns-collapse-id': payload.tag.slice(0, 64) } : {})
      },
      payload: {
        aps: {
          sound: 'default',
          'thread-id': payload.topic
        }
      }
    }
  }
}
