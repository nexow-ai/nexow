// @vitest-environment node
//
// The FCM transport itself: what goes on the wire, and what comes back.
//
// The delicate half is the reply. FCM reports a dead token in the BODY of a
// 400, next to every other reason a 400 happens — a malformed message, a bad
// project id, an expired credential. Reading those as "the token is gone"
// deletes live subscriptions on our own bug; reading a real UNREGISTERED as
// transient keeps dead rows forever and slows every send. Both failures are
// invisible until someone counts subscriptions.
//
// The access token is the other: a fan-out to five devices must mint ONE, or
// every notification costs five RSA signatures and five round trips to Google.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const config = vi.hoisted(() => ({
  value: { fcm: { projectId: 'proj-1', clientEmail: 'push@proj.iam', privateKey: '' } }
}))
vi.mock('#imports', () => ({ useRuntimeConfig: () => config.value }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => config.value }))

// Signing is Web Crypto over a real PKCS#8 key; generating one per test run
// keeps this honest without shipping a private key in the repo.
const keyPair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 1, 3]), hash: 'SHA-256' },
  true,
  ['sign', 'verify']
)
const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)
const PEM = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array(pkcs8)))}\n-----END PRIVATE KEY-----`

const { readFcmCredentials, sendFcmPush } = await import('~~/server/utils/fcmPush')

const CREDS = { projectId: 'proj-1', clientEmail: 'push@proj.iam', privateKey: PEM }
const PAYLOAD = {
  title: 'Nexow',
  body: 'A thing happened',
  topic: 'alerts' as const,
  tag: 'bot-42',
  url: '/?panel=bots',
  at: 1758625200000,
  data: { runId: 'r1', count: 3, ok: true }
}

let fetchMock: ReturnType<typeof vi.fn>
/** Every request the module made, in order. */
let calls: { url: string, init: RequestInit }[]

/** How many times the OAuth exchange was hit. */
const tokenExchanges = () => calls.filter((c) => c.url.includes('oauth2.googleapis.com')).length

/** The FCM message body of the nth send. */
function sentMessage(n = 0): Record<string, any> {
  const send = calls.filter((c) => c.url.includes('fcm.googleapis.com'))[n]
  return JSON.parse(String(send?.init.body)).message
}

function respondWith(sendResponse: () => Response) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('oauth2.googleapis.com')) {
      return new Response(JSON.stringify({ access_token: `tok-${tokenExchanges()}`, expires_in: 3600 }), { status: 200 })
    }
    return sendResponse()
  })
}

beforeEach(() => {
  calls = []
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  respondWith(() => new Response('{}', { status: 200 }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readFcmCredentials', () => {
  it('is null until all three parts are configured', () => {
    config.value.fcm = { projectId: '', clientEmail: '', privateKey: '' }
    expect(readFcmCredentials()).toBeNull()

    config.value.fcm = { projectId: 'p', clientEmail: 'c', privateKey: '' }
    expect(readFcmCredentials()).toBeNull()
  })

  it('unescapes a PEM that a secret store flattened', () => {
    // Most secret stores cannot hold a real newline, so the key arrives with
    // literal \n — and Web Crypto would reject it verbatim.
    config.value.fcm = { projectId: 'p', clientEmail: 'c', privateKey: 'line1\\nline2' }
    expect(readFcmCredentials()?.privateKey).toBe('line1\nline2')
  })
})

describe('the message on the wire', () => {
  it('carries the token, the notification and the data', async () => {
    await sendFcmPush(CREDS, { endpoint: 'token-1', platform: 'ios' }, PAYLOAD)
    const message = sentMessage()

    expect(message.token).toBe('token-1')
    expect(message.notification).toEqual({ title: 'Nexow', body: 'A thing happened' })
    // FCM data values must be strings; the payload contract allows scalars.
    expect(message.data).toMatchObject({ runId: 'r1', count: '3', ok: 'true', topic: 'alerts' })
    expect(message.data.url).toBe('/?panel=bots')
  })

  it('collapses on both platforms with the same tag', async () => {
    await sendFcmPush(CREDS, { endpoint: 'token-1' }, PAYLOAD)
    const message = sentMessage()

    // A bot firing every minute leaves one entry on the lock screen, not sixty.
    expect(message.android.collapse_key).toBe('bot-42')
    expect(message.android.notification.tag).toBe('bot-42')
    expect(message.apns.headers['apns-collapse-id']).toBe('bot-42')
  })

  it('omits the collapse keys when the payload has no tag', async () => {
    await sendFcmPush(CREDS, { endpoint: 'token-1' }, { title: 'Hi', topic: 'system' as const })
    const message = sentMessage()

    expect(message.android.collapse_key).toBeUndefined()
    expect(message.apns.headers['apns-collapse-id']).toBeUndefined()
    // A body-less notification sends no empty body field.
    expect(message.notification).toEqual({ title: 'Hi' })
  })

  it('goes to the configured project', async () => {
    await sendFcmPush(CREDS, { endpoint: 'token-1' }, PAYLOAD)
    const send = calls.find((c) => c.url.includes('fcm.googleapis.com'))

    expect(send?.url).toBe('https://fcm.googleapis.com/v1/projects/proj-1/messages:send')
    expect((send?.init.headers as Record<string, string>).authorization).toMatch(/^Bearer tok-/)
  })
})

describe('the access token', () => {
  it('is minted once and reused across sends', async () => {
    // A service account this file has not used yet, so the cache starts cold —
    // and the cache being keyed by account is itself the thing being shown: a
    // deployment that rotates its credentials must not keep signing with the
    // old one.
    const fresh = { ...CREDS, clientEmail: 'fanout@proj.iam' }

    await sendFcmPush(fresh, { endpoint: 'token-1' }, PAYLOAD)
    await sendFcmPush(fresh, { endpoint: 'token-2' }, PAYLOAD)
    await sendFcmPush(fresh, { endpoint: 'token-3' }, PAYLOAD)

    expect(tokenExchanges()).toBe(1)
    expect(calls.filter((c) => c.url.includes('fcm.googleapis.com'))).toHaveLength(3)
  })

  it('reports a credential failure without expiring the device', async () => {
    // Our problem, not the phone's: a row deleted here would be a subscription
    // lost to a server misconfiguration.
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response('nope', { status: 401 })
    })

    const result = await sendFcmPush(
      { ...CREDS, clientEmail: 'other@proj.iam' },
      { endpoint: 'token-9' },
      PAYLOAD
    )

    expect(result.ok).toBe(false)
    expect(result.expired).toBe(false)
  })
})

describe('what counts as a dead token', () => {
  it('404 is gone', async () => {
    respondWith(() => new Response('{}', { status: 404 }))
    const result = await sendFcmPush(CREDS, { endpoint: 'token-a' }, PAYLOAD)

    expect(result.expired).toBe(true)
  })

  it('400 UNREGISTERED is gone', async () => {
    respondWith(() => new Response(JSON.stringify({
      error: { status: 'INVALID_ARGUMENT', details: [{ errorCode: 'UNREGISTERED' }] }
    }), { status: 400 }))

    expect((await sendFcmPush(CREDS, { endpoint: 'token-b' }, PAYLOAD)).expired).toBe(true)
  })

  it('a plain 400 is OUR bug and keeps the row', async () => {
    // A malformed message must not look like a dead device, or a bad deploy
    // silently empties the subscription table.
    respondWith(() => new Response(JSON.stringify({
      error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at message.data' }
    }), { status: 400 }))

    const result = await sendFcmPush(CREDS, { endpoint: 'token-c' }, PAYLOAD)
    expect(result.ok).toBe(false)
    expect(result.expired).toBe(false)
  })

  it('a 500 is transient', async () => {
    respondWith(() => new Response('upstream', { status: 503 }))
    expect((await sendFcmPush(CREDS, { endpoint: 'token-d' }, PAYLOAD)).expired).toBe(false)
  })

  it('never throws when the network does', async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('oauth2')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
      }
      throw new Error('socket hang up')
    })

    const result = await sendFcmPush(CREDS, { endpoint: 'token-e' }, PAYLOAD)
    expect(result).toMatchObject({ ok: false, expired: false })
    expect(result.error).toContain('socket hang up')
  })
})
