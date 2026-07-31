// @vitest-environment node
//
// The encryption half of Web Push is the kind of code that fails silently: an
// off-by-one in the header layout or a wrong HKDF info string produces a body
// the push service happily relays and the browser silently discards. So the
// round-trip test below DECRYPTS what encryptPushPayload produced, using the
// same steps a service worker would — if the derivation is wrong anywhere, the
// AES-GCM tag check fails and the test throws.
import { describe, it, expect } from 'vitest'
import { webcrypto } from 'node:crypto'
import {
  b64urlDecode,
  b64urlEncode,
  encryptPushPayload,
  pushAudience,
  vapidAuthHeader,
  MAX_PAYLOAD_BYTES,
  sendWebPush,
  type VapidKeys
} from '~~/server/utils/webPush'

const subtle = webcrypto.subtle

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  return b64urlEncode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
}

/** Stand in for a browser: a P-256 keypair plus a 16-byte auth secret, which is
 *  exactly what PushSubscription.getKey() hands the app. */
async function makeFakeSubscription() {
  const keys = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publicRaw = new Uint8Array(await subtle.exportKey('raw', keys.publicKey))
  const authSecret = webcrypto.getRandomValues(new Uint8Array(16))
  return {
    endpoint: 'https://push.example.com/send/abc123',
    p256dh: b64url(publicRaw),
    auth: b64url(authSecret),
    privateKey: keys.privateKey,
    publicRaw,
    authSecret
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * Hand a byte view to WebCrypto.
 *
 * Since TypeScript 5.7 `Uint8Array` is generic over its backing buffer, so
 * `new Uint8Array(…)` is `Uint8Array<ArrayBufferLike>` while the crypto signatures
 * want a view over a plain `ArrayBuffer`. The bytes are identical — only the type
 * parameter differs — so this is a typing adapter, not a reinterpretation.
 *
 * Targets `NodeJS.BufferSource` and not the DOM `BufferSource`: this file drives
 * `webcrypto` from `node:crypto`, whose overloads are declared with Node's own
 * variant, and the two are not mutually assignable.
 */
const asBytes = (v: Uint8Array): NodeJS.BufferSource => v as NodeJS.BufferSource

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const saltKey = await subtle.importKey('raw', asBytes(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const prk = new Uint8Array(await subtle.sign('HMAC', saltKey, asBytes(ikm)))
  const prkKey = await subtle.importKey('raw', asBytes(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const out = new Uint8Array(await subtle.sign('HMAC', prkKey, asBytes(concat(info, new Uint8Array([1])))))
  return out.slice(0, length)
}

/** What a service worker does with the bytes: parse the aes128gcm header, redo
 *  the key agreement from the browser's side, decrypt. */
async function decryptAsBrowser(
  body: Uint8Array,
  sub: Awaited<ReturnType<typeof makeFakeSubscription>>
): Promise<string> {
  const salt = body.slice(0, 16)
  const keyIdLength = body[20]!
  const serverPublicRaw = body.slice(21, 21 + keyIdLength)
  const ciphertext = body.slice(21 + keyIdLength)

  const serverPublicKey = await subtle.importKey(
    'raw',
    serverPublicRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const shared = new Uint8Array(
    await subtle.deriveBits({ name: 'ECDH', public: serverPublicKey }, sub.privateKey, 256)
  )

  const enc = new TextEncoder()
  const keyInfo = concat(enc.encode('WebPush: info\0'), sub.publicRaw, serverPublicRaw)
  const ikm = await hkdf(sub.authSecret, shared, keyInfo, 32)
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)

  const aesKey = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt'])
  const plain = new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext)
  )
  // Strip the record delimiter the encoder appends.
  return new TextDecoder().decode(plain.slice(0, -1))
}

async function makeVapidKeys(): Promise<VapidKeys & { publicKeyBytes: Uint8Array }> {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const publicKeyBytes = new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
  const jwk = await subtle.exportKey('jwk', pair.privateKey)
  return {
    publicKey: b64url(publicKeyBytes),
    privateKey: jwk.d!,
    subject: 'mailto:test@nexow.ai',
    publicKeyBytes
  }
}

describe('base64url', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63])
    expect([...b64urlDecode(b64urlEncode(bytes))]).toEqual([...bytes])
  })

  it('emits no padding and no +/ characters', () => {
    // Those three are what break a URL-safe field; the whole point of base64url.
    const encoded = b64urlEncode(new Uint8Array([251, 255, 190, 239]))
    expect(encoded).not.toMatch(/[+/=]/)
  })

  it('decodes input that arrived without padding', () => {
    // Subscription keys are stored unpadded; atob would reject them raw.
    expect(() => b64urlDecode('AQID')).not.toThrow()
    expect([...b64urlDecode('AQID')]).toEqual([1, 2, 3])
  })
})

describe('pushAudience', () => {
  it('reduces an endpoint to its origin', () => {
    // The `aud` claim is the origin — a full URL there is rejected by FCM.
    expect(pushAudience('https://fcm.googleapis.com/fcm/send/abc?x=1')).toBe('https://fcm.googleapis.com')
  })
})

describe('vapidAuthHeader', () => {
  it('produces a verifiable ES256 JWT bound to the endpoint origin', async () => {
    const keys = await makeVapidKeys()
    const header = await vapidAuthHeader(keys, 'https://push.example.com/send/abc', 1_000_000)

    expect(header.startsWith('vapid t=')).toBe(true)
    const [, token] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? []
    expect(token).toBeTruthy()

    const [h, p, s] = token!.split('.')
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(h!)))).toEqual({ typ: 'JWT', alg: 'ES256' })

    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p!)))
    expect(payload.aud).toBe('https://push.example.com')
    expect(payload.sub).toBe('mailto:test@nexow.ai')
    // 12h lifetime, well inside the spec's 24h cap.
    expect(payload.exp).toBe(1_000_000 + 12 * 60 * 60)

    // The signature must actually verify against the advertised public key —
    // otherwise every push service returns 401 and nothing explains why.
    const verifyKey = await subtle.importKey(
      'raw',
      asBytes(keys.publicKeyBytes),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    )
    const valid = await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      asBytes(b64urlDecode(s!)),
      new TextEncoder().encode(`${h}.${p}`)
    )
    expect(valid).toBe(true)
  })

  it('advertises the public key in the k= parameter', async () => {
    const keys = await makeVapidKeys()
    const header = await vapidAuthHeader(keys, 'https://push.example.com/send/abc')
    expect(header.endsWith(`, k=${keys.publicKey}`)).toBe(true)
  })
})

describe('encryptPushPayload', () => {
  it('produces a body the subscribing browser can decrypt', async () => {
    const sub = await makeFakeSubscription()
    const body = await encryptPushPayload(sub, JSON.stringify({ title: 'BTC alert' }))
    expect(await decryptAsBrowser(body, sub)).toBe('{"title":"BTC alert"}')
  })

  it('lays out the aes128gcm header exactly as RFC 8188 specifies', async () => {
    const sub = await makeFakeSubscription()
    const body = await encryptPushPayload(sub, 'hi')

    // salt(16) | rs(4, big-endian) | idlen(1) | server key(65) | ciphertext
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    expect(view.getUint32(16, false)).toBe(4096)
    expect(body[20]).toBe(65)
    expect(body[21]).toBe(0x04) // uncompressed point marker
    // 'hi' + the 0x02 delimiter, plus the 16-byte GCM tag.
    expect(body.length).toBe(16 + 5 + 65 + 3 + 16)
  })

  it('uses a fresh salt and ephemeral key per call', async () => {
    // Reusing either across sends would leak plaintext relationships to the push
    // service, which sees every message for an endpoint.
    const sub = await makeFakeSubscription()
    const a = await encryptPushPayload(sub, 'same')
    const b = await encryptPushPayload(sub, 'same')
    expect(b64urlEncode(a.slice(0, 16))).not.toBe(b64urlEncode(b.slice(0, 16)))
    expect(b64urlEncode(a.slice(21, 86))).not.toBe(b64urlEncode(b.slice(21, 86)))
  })

  it('rejects a subscription key that is not an uncompressed P-256 point', async () => {
    await expect(
      encryptPushPayload({ p256dh: b64urlEncode(new Uint8Array(65)), auth: b64urlEncode(new Uint8Array(16)) }, 'x')
    ).rejects.toThrow(/uncompressed/)
  })
})

describe('sendWebPush', () => {
  it('refuses an oversized payload without calling the push service', async () => {
    const sub = await makeFakeSubscription()
    const keys = await makeVapidKeys()
    let called = false
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => { called = true; return new Response('', { status: 201 }) }) as typeof fetch
    try {
      const result = await sendWebPush(keys, sub, 'x'.repeat(MAX_PAYLOAD_BYTES + 1))
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/too large/i)
      expect(called).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('marks 410 Gone as expired so the caller deletes the row', async () => {
    const sub = await makeFakeSubscription()
    const keys = await makeVapidKeys()
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('', { status: 410 })) as typeof fetch
    try {
      const result = await sendWebPush(keys, sub, 'hi')
      expect(result).toMatchObject({ ok: false, status: 410, expired: true })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('reports a transient failure without marking it expired', async () => {
    const sub = await makeFakeSubscription()
    const keys = await makeVapidKeys()
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch
    try {
      const result = await sendWebPush(keys, sub, 'hi')
      expect(result).toMatchObject({ ok: false, status: 503, expired: false })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('never throws when the network itself fails', async () => {
    // Push is a side effect of a bot run; a DNS failure must not take the run
    // down with it.
    const sub = await makeFakeSubscription()
    const keys = await makeVapidKeys()
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => { throw new Error('ENOTFOUND') }) as typeof fetch
    try {
      const result = await sendWebPush(keys, sub, 'hi')
      expect(result).toMatchObject({ ok: false, status: 0, expired: false, error: 'ENOTFOUND' })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('sends the headers a push service requires', async () => {
    const sub = await makeFakeSubscription()
    const keys = await makeVapidKeys()
    let seen: RequestInit | undefined
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      seen = init
      return new Response('', { status: 201 })
    }) as typeof fetch
    try {
      await sendWebPush(keys, sub, 'hi', { ttlSeconds: 60, urgency: 'high' })
      const headers = seen?.headers as Record<string, string>
      expect(headers['Content-Encoding']).toBe('aes128gcm')
      expect(headers['TTL']).toBe('60')
      expect(headers['Urgency']).toBe('high')
      expect(headers.Authorization).toMatch(/^vapid t=/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
