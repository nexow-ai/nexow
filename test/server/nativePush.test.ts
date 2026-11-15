// @vitest-environment node
//
// Push to the native app: the FCM message, and the fan-out's choice of
// transport per row.
//
// Two transports now share one table, one topic filter and one set of failure
// counters, and the failures worth guarding against are the ones where a row
// meets the wrong wire:
//
//   * a phone sent through Web Push would be encrypted to keys it does not
//     have — and 0152 made those columns nullable, so nothing in the schema
//     stops it any more;
//   * a browser sent through FCM would be handed a token Google has never
//     issued;
//   * and a deployment with only ONE transport configured must keep serving
//     that one instead of reporting itself as having no push at all.
//
// Reaping is the other half: FCM says "this token is gone" in a body, not a
// status, and confusing that with "your message was malformed" either deletes
// live subscriptions or keeps dead ones forever.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Rest-typed so the forwarding mocks below can spread into them.
const sendWebPush = vi.fn(async (..._args: unknown[]) => ({ ok: true, status: 201, expired: false }))
const readVapidKeys = vi.fn((..._args: unknown[]) => (
  { publicKey: 'PUB', privateKey: 'PRIV', subject: 'mailto:a@b.c' } as { publicKey: string, privateKey: string, subject: string } | null
))

vi.mock('~~/server/utils/webPush', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/webPush')>()),
  sendWebPush: (...args: unknown[]) => sendWebPush(...args),
  readVapidKeys: (...args: unknown[]) => readVapidKeys(...args)
}))

const fcmState = vi.hoisted(() => ({
  creds: { projectId: 'proj', clientEmail: 'push@proj.iam', privateKey: 'PEM' } as
    { projectId: string, clientEmail: string, privateKey: string } | null,
  /** Every (sub, payload) sendFcmPush was handed. */
  calls: [] as { endpoint: string, payload: Record<string, unknown> }[],
  result: { ok: true, status: 200, expired: false } as Record<string, unknown>
}))

vi.mock('~~/server/utils/fcmPush', () => ({
  readFcmCredentials: () => fcmState.creds,
  sendFcmPush: async (_creds: unknown, sub: { endpoint: string }, payload: Record<string, unknown>) => {
    fcmState.calls.push({ endpoint: sub.endpoint, payload })
    return fcmState.result
  }
}))

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  deleted: [] as string[],
  updates: [] as { ids: string[], patch: Row }[]
}))

function supabase() {
  return {
    from() {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        contains: () => b,
        maybeSingle: async () => ({ data: null, error: null }),
        limit: async () => ({ data: db.rows, error: null }),
        delete: () => ({
          in: async (_col: string, ids: string[]) => {
            db.deleted.push(...ids)
            return { error: null }
          }
        }),
        update: (patch: Row) => ({
          in: async (_col: string, ids: string[]) => {
            db.updates.push({ ids, patch })
            return { error: null }
          },
          eq: async (_col: string, id: string) => {
            db.updates.push({ ids: [id], patch })
            return { error: null }
          }
        })
      }
      return b
    }
  }
}

const { pushToUser } = await import('~~/server/utils/pushSender')

const MESSAGE = { title: 'Nexow', body: 'A thing happened', topic: 'alerts' as const }

beforeEach(() => {
  db.rows = []
  db.deleted = []
  db.updates = []
  fcmState.calls = []
  fcmState.creds = { projectId: 'proj', clientEmail: 'push@proj.iam', privateKey: 'PEM' }
  fcmState.result = { ok: true, status: 200, expired: false }
  sendWebPush.mockClear()
  sendWebPush.mockResolvedValue({ ok: true, status: 201, expired: false })
  readVapidKeys.mockReturnValue({ publicKey: 'PUB', privateKey: 'PRIV', subject: 'mailto:a@b.c' })
})

const webRow = (over: Row = {}): Row => ({
  id: 'w-1',
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  p256dh: 'PK',
  auth: 'AK',
  failure_count: 0,
  platform: 'web',
  ...over
})

const nativeRow = (over: Row = {}): Row => ({
  id: 'n-1',
  endpoint: 'registration-token-1',
  p256dh: null,
  auth: null,
  failure_count: 0,
  platform: 'ios',
  ...over
})

describe('choosing a transport per row', () => {
  it('sends a phone through FCM and a browser through Web Push', async () => {
    db.rows = [webRow(), nativeRow()]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(summary.sent).toBe(2)
    expect(fcmState.calls.map((c) => c.endpoint)).toEqual(['registration-token-1'])
    expect(sendWebPush).toHaveBeenCalledTimes(1)
    // The web send gets the endpoint it was stored with, never the token.
    expect((sendWebPush.mock.calls[0] as unknown[])[1]).toMatchObject({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc'
    })
  })

  it('hands FCM the payload object, not the encrypted web body', async () => {
    db.rows = [nativeRow()]

    await pushToUser(supabase() as never, 'user-1', MESSAGE)

    // Web Push takes a JSON string it encrypts; FCM composes the notification
    // itself and needs the fields.
    expect(fcmState.calls[0]?.payload).toMatchObject({ title: 'Nexow', topic: 'alerts' })
  })

  it('treats an android row as native too', async () => {
    db.rows = [nativeRow({ platform: 'android', endpoint: 'token-android' })]

    await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(fcmState.calls.map((c) => c.endpoint)).toEqual(['token-android'])
    expect(sendWebPush).not.toHaveBeenCalled()
  })

  it('treats a row with no platform as web, as rows written before 0152 are', async () => {
    db.rows = [webRow({ platform: undefined })]

    await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(sendWebPush).toHaveBeenCalledTimes(1)
    expect(fcmState.calls).toHaveLength(0)
  })
})

describe('a deployment with only one transport', () => {
  it('still pushes to phones when Web Push is not configured', async () => {
    readVapidKeys.mockReturnValue(null as never)
    db.rows = [nativeRow(), webRow()]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(summary.skipped).toBe(false)
    expect(summary.sent).toBe(1)
    // The browser row failed for want of keys — and is KEPT, because the
    // endpoint is fine and the deployment is what is missing.
    expect(summary.failed).toBe(1)
    expect(db.deleted).toHaveLength(0)
  })

  it('still pushes to browsers when FCM is not configured', async () => {
    fcmState.creds = null
    db.rows = [webRow(), nativeRow()]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(summary.sent).toBe(1)
    expect(summary.failed).toBe(1)
    expect(db.deleted).toHaveLength(0)
  })

  it('reports push as absent only when neither is configured', async () => {
    readVapidKeys.mockReturnValue(null as never)
    fcmState.creds = null
    db.rows = [webRow()]

    expect((await pushToUser(supabase() as never, 'user-1', MESSAGE)).skipped).toBe(true)
  })
})

describe('reaping native tokens', () => {
  it('deletes a row FCM says is gone', async () => {
    fcmState.result = { ok: false, status: 404, expired: true }
    db.rows = [nativeRow()]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(summary.removed).toBe(1)
    expect(db.deleted).toEqual(['n-1'])
  })

  it('keeps a row that merely failed', async () => {
    fcmState.result = { ok: false, status: 500, expired: false }
    db.rows = [nativeRow()]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(summary.removed).toBe(0)
    expect(summary.failed).toBe(1)
    expect(db.updates.at(-1)?.patch).toMatchObject({ failure_count: 1 })
  })
})

describe('a web row that lost its keys', () => {
  it('is never sent, and never silently deleted', async () => {
    // 0152 relaxed the NOT NULLs for native rows; the CHECK keeps web rows
    // honest in the database, but the sender must not assume it was applied.
    db.rows = [webRow({ p256dh: null, auth: null })]

    const summary = await pushToUser(supabase() as never, 'user-1', MESSAGE)

    expect(sendWebPush).not.toHaveBeenCalled()
    expect(summary.failed).toBe(1)
    expect(db.deleted).toHaveLength(0)
  })
})
