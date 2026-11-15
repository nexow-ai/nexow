// @vitest-environment node
//
// The Web Push HTTP surface — `server/api/push/{key.get,subscribe,unsubscribe,test}`.
//
// The crypto and the sender are covered elsewhere (test/server/webPush.test.ts,
// pushSender.test.ts); what these routes decide is who may register, re-own and
// silence a push endpoint, and that is where the interesting failures live:
//
//   * a push endpoint is a URL this server will later POST to. It is validated as a
//     fetch target — https only, length-bounded — so a stored row cannot turn the
//     sender into a request generator aimed at a host of someone else's choosing;
//   * the row is keyed by ENDPOINT, globally, because a subscription belongs to a
//     service-worker registration rather than an account. Re-subscribing re-owns it,
//     and must reset the previous owner's failure counters;
//   * unsubscribe is scoped by user_id AND endpoint: the endpoint is the only handle
//     a client has, so an unscoped delete would let anyone who learns one silence
//     someone else's alerts;
//   * "push isn't configured here" is an absent feature (publicKey: null), not an
//     error — except on /test, which is a diagnostic and must fail loudly;
//   * a test that reached nobody is a FAILED test, not a cheerful { sent: 0 }.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { DEFAULT_PUSH_TOPICS } from '~/native/pushContract'

type Row = Record<string, any>

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
const db = vi.hoisted(() => ({
  subs: [] as Row[],
  upsertError: false,
  deleteError: false,
  selectError: false,
  /** What pushToSubscriptions should report. */
  summary: { sent: 1, failed: 0, removed: 0 } as Record<string, number>,
  pushCalls: [] as Row[][]
}))
const vapid = vi.hoisted(() => ({
  keys: { publicKey: 'PUB-KEY', privateKey: 'PRIV', subject: 'mailto:a@b.c' } as Record<string, string> | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/webPush', () => ({
  readVapidKeys: () => vapid.keys
}))

// This suite covers the HTTP surface, not either transport. FCM reports itself
// unconfigured so these routes behave exactly as they did before it existed.
vi.mock('~~/server/utils/fcmPush', () => ({
  readFcmCredentials: () => null
}))

vi.mock('~~/server/utils/pushSender', () => ({
  pushToSubscriptions: vi.fn(async (_db: unknown, _keys: unknown, rows: Row[]) => {
    db.pushCalls.push(rows)
    return db.summary
  })
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from(table: string) {
      if (table !== 'user_push_subscriptions') throw new Error(`unexpected table ${table}`)
      return {
        upsert: async (row: Row, opts?: { onConflict?: string }) => {
          if (db.upsertError) return { error: { message: 'upsert failed' } }
          const key = opts?.onConflict ?? 'endpoint'
          const at = db.subs.findIndex((r) => r[key] === row[key])
          if (at >= 0) db.subs[at] = { ...row }
          else db.subs.push({ ...row })
          return { error: null }
        },
        delete: () => {
          const eqs: [string, unknown][] = []
          const b = {
            eq(col: string, v: unknown) {
              eqs.push([col, v])
              // The handler awaits after the LAST eq; model that with a thenable.
              return b
            },
            then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
              if (db.deleteError) return Promise.resolve({ error: { message: 'delete failed' } }).then(resolve, reject)
              db.subs = db.subs.filter((r) => !eqs.every(([c, v]) => r[c] === v))
              return Promise.resolve({ error: null }).then(resolve, reject)
            }
          }
          return b
        },
        select: () => {
          const eqs: [string, unknown][] = []
          const b = {
            eq(col: string, v: unknown) { eqs.push([col, v]); return b },
            async limit(n: number) {
              if (db.selectError) return { data: null, error: { message: 'read failed' } }
              return {
                data: db.subs.filter((r) => eqs.every(([c, v]) => r[c] === v)).slice(0, n),
                error: null
              }
            }
          }
          return b
        }
      }
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<any> | any
let pushKey: Handler
let subscribe: Handler
let unsubscribe: Handler
let pushTest: Handler

beforeAll(async () => {
  pushKey = (await import('~~/server/api/push/key.get')).default as unknown as Handler
  subscribe = (await import('~~/server/api/push/subscribe.post')).default as unknown as Handler
  unsubscribe = (await import('~~/server/api/push/unsubscribe.post')).default as unknown as Handler
  pushTest = (await import('~~/server/api/push/test.post')).default as unknown as Handler
})

const event = () => ({}) as unknown

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123'
const KEYS = { p256dh: 'B'.repeat(87) + '=', auth: 'A'.repeat(22) }

beforeEach(() => {
  db.subs = []
  db.upsertError = false
  db.deleteError = false
  db.selectError = false
  db.summary = { sent: 1, failed: 0, removed: 0 }
  db.pushCalls = []
  vapid.keys = { publicKey: 'PUB-KEY', privateKey: 'PRIV', subject: 'mailto:a@b.c' }
  authState.user = { sub: 'user-1' }
  bodyToReturn = { endpoint: ENDPOINT, keys: KEYS }
})

describe('GET /api/push/key', () => {
  it('serves the VAPID public key', async () => {
    expect(await pushKey(event())).toEqual({ publicKey: 'PUB-KEY' })
  })

  it('answers null — not an error — when the deployment has no push', async () => {
    vapid.keys = null
    // The UI renders this as "push unavailable", so it must not throw.
    expect(await pushKey(event())).toEqual({ publicKey: null })
  })
})

describe('POST /api/push/subscribe', () => {
  it('stores the subscription with the default topics', async () => {
    const res = await subscribe(event())

    expect(res).toEqual({ ok: true, topics: [...DEFAULT_PUSH_TOPICS] })
    expect(db.subs).toHaveLength(1)
    expect(db.subs[0]).toMatchObject({ user_id: 'user-1', endpoint: ENDPOINT, p256dh: KEYS.p256dh, auth: KEYS.auth })
  })

  it('marks a browser subscription as the web platform', async () => {
    await subscribe(event())
    expect(db.subs[0]!.platform).toBe('web')
  })

  it('takes a registration token from the native app, with no keys', async () => {
    // A phone has no PushSubscription and therefore no p256dh/auth: the
    // platform encrypts, and the server authenticates to FCM rather than to
    // the device (see migration 0152).
    bodyToReturn = { endpoint: 'f'.repeat(140), platform: 'ios' }

    await expect(subscribe(event())).resolves.toMatchObject({ ok: true })
    expect(db.subs[0]).toMatchObject({ platform: 'ios', p256dh: null, auth: null })
  })

  it('refuses a native token that is too short to be one', async () => {
    bodyToReturn = { endpoint: 'nope', platform: 'android' }
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('refuses a native token with characters a token never has', async () => {
    bodyToReturn = { endpoint: `${'a'.repeat(60)} or 1=1`, platform: 'android' }
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('still demands a URL and keys when no platform is claimed', async () => {
    // An unknown platform falls back to 'web' rather than trusting the client
    // into the laxer branch.
    bodyToReturn = { endpoint: 'f'.repeat(140), platform: 'windows' }
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('re-owns an endpoint another account registered, and clears its failure history', async () => {
    db.subs = [{
      user_id: 'user-OLD', endpoint: ENDPOINT, p256dh: 'x', auth: 'y',
      failure_count: 7, last_failure_at: '2026-01-01T00:00:00.000Z'
    }]

    authState.user = { sub: 'user-NEW' }
    await subscribe(event())

    // One endpoint, one row — the newest subscriber owns it.
    expect(db.subs).toHaveLength(1)
    expect(db.subs[0]!.user_id).toBe('user-NEW')
    // A re-subscribe is a fresh start; the previous owner's failures are not
    // this subscription's problem and must not get it pruned early.
    expect(db.subs[0]!.failure_count).toBe(0)
    expect(db.subs[0]!.last_failure_at).toBeNull()
  })

  it('preserves an explicit empty topic list as a complete opt-out', async () => {
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS, topics: [] }
    const result = await subscribe(event())
    expect(result.topics).toEqual([])
    expect(db.subs[0]!.topics).toEqual([])
  })

  it('keeps only the topics it recognises, and falls back when none survive', async () => {
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS, topics: ['system', 'system', 'not-a-topic'] }
    const kept = await subscribe(event())
    expect(kept.topics).toEqual(['system'])

    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS, topics: ['nonsense', 'also-nonsense'] }
    const fallback = await subscribe(event())
    expect(fallback.topics).toEqual([...DEFAULT_PUSH_TOPICS])
  })

  it('refuses an endpoint that is not an https URL — this row becomes a fetch target', async () => {
    const hostile = [
      'http://fcm.googleapis.com/send/abc', // plaintext
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://internal.host/x',
      'not a url at all',
      `https://evil.test/${'x'.repeat(2100)}`, // over the length cap
      '',
      42,
      null
    ]
    for (const endpoint of hostile) {
      bodyToReturn = { endpoint, keys: KEYS }
      await expect(subscribe(event()), String(endpoint)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(db.subs).toHaveLength(0)
  })

  it('refuses malformed key material', async () => {
    const bad = [
      { p256dh: '', auth: KEYS.auth },
      { p256dh: KEYS.p256dh, auth: '' },
      { p256dh: 'not base64url!!', auth: KEYS.auth },
      { p256dh: 'B'.repeat(200), auth: KEYS.auth }, // over cap
      { p256dh: KEYS.p256dh, auth: 'A'.repeat(100) } // over cap
    ]
    for (const keys of bad) {
      bodyToReturn = { endpoint: ENDPOINT, keys }
      await expect(subscribe(event()), JSON.stringify(keys)).rejects.toMatchObject({ statusCode: 400 })
    }
    // …and with no keys at all.
    bodyToReturn = { endpoint: ENDPOINT }
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(db.subs).toHaveLength(0)
  })

  it('truncates the user agent and drops an over-long device key', async () => {
    bodyToReturn = { endpoint: ENDPOINT, keys: KEYS, userAgent: 'U'.repeat(900), deviceKey: 'd'.repeat(200) }
    await subscribe(event())
    expect(db.subs[0]!.user_agent).toHaveLength(512)
    expect(db.subs[0]!.device_key).toBeNull()
  })

  it('refuses a signed-out caller', async () => {
    authState.user = null
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.subs).toHaveLength(0)
  })

  it('surfaces a storage failure as 500', async () => {
    db.upsertError = true
    await expect(subscribe(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('POST /api/push/unsubscribe', () => {
  beforeEach(() => {
    db.subs = [
      { user_id: 'user-1', endpoint: ENDPOINT },
      { user_id: 'user-2', endpoint: 'https://push.example.com/other' }
    ]
    bodyToReturn = { endpoint: ENDPOINT }
  })

  it('removes the caller\'s own subscription', async () => {
    expect(await unsubscribe(event())).toEqual({ ok: true })
    expect(db.subs.map((r) => r.user_id)).toEqual(['user-2'])
  })

  it('cannot silence another account, even knowing their endpoint', async () => {
    // The endpoint is the only handle a client has; the user_id filter is what
    // stops it being a remote mute button.
    bodyToReturn = { endpoint: 'https://push.example.com/other' }
    await unsubscribe(event())
    expect(db.subs).toHaveLength(2)
  })

  it('refuses a signed-out caller and a missing endpoint', async () => {
    authState.user = null
    await expect(unsubscribe(event())).rejects.toMatchObject({ statusCode: 401 })

    authState.user = { sub: 'user-1' }
    for (const endpoint of [undefined, '', 42]) {
      bodyToReturn = { endpoint }
      await expect(unsubscribe(event()), String(endpoint)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(db.subs).toHaveLength(2)
  })

  it('surfaces a delete failure as 500', async () => {
    db.deleteError = true
    await expect(unsubscribe(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('POST /api/push/test', () => {
  beforeEach(() => {
    db.subs = [
      { id: 's1', user_id: 'user-1', endpoint: ENDPOINT, p256dh: 'x', auth: 'y', failure_count: 0 },
      { id: 's2', user_id: 'user-1', endpoint: 'https://push.example.com/second', p256dh: 'x', auth: 'y', failure_count: 0 },
      { id: 's3', user_id: 'user-2', endpoint: 'https://push.example.com/theirs', p256dh: 'x', auth: 'y', failure_count: 0 }
    ]
    bodyToReturn = {}
  })

  it('pushes to every device the caller owns, and nobody else\'s', async () => {
    const summary = await pushTest(event())
    expect(summary).toEqual({ sent: 1, failed: 0, removed: 0 })
    expect(db.pushCalls[0]!.map((r) => r.id)).toEqual(['s1', 's2'])
  })

  it('targets one endpoint when the caller names it', async () => {
    bodyToReturn = { endpoint: ENDPOINT }
    await pushTest(event())
    expect(db.pushCalls[0]!.map((r) => r.id)).toEqual(['s1'])
  })

  it('fails loudly when the deployment has no push configured', async () => {
    // Unlike key.get, this one is a diagnostic — silence would be the bug.
    vapid.keys = null
    await expect(pushTest(event())).rejects.toMatchObject({ statusCode: 503 })
  })

  it('404s when this device is not subscribed', async () => {
    bodyToReturn = { endpoint: 'https://push.example.com/unknown' }
    await expect(pushTest(event())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('treats "reached nobody" as a failure rather than a cheerful sent: 0', async () => {
    db.summary = { sent: 0, failed: 1, removed: 0 }
    await expect(pushTest(event())).rejects.toMatchObject({ statusCode: 502 })
  })

  it('tells the user to re-subscribe when the push service dropped them', async () => {
    db.summary = { sent: 0, failed: 0, removed: 1 }
    await expect(pushTest(event())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: expect.stringContaining('turn push off and on again')
    })
  })

  it('refuses a signed-out caller and surfaces a read failure', async () => {
    authState.user = null
    await expect(pushTest(event())).rejects.toMatchObject({ statusCode: 401 })

    authState.user = { sub: 'user-1' }
    db.selectError = true
    await expect(pushTest(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})
