// @vitest-environment node
//
// The fan-out's job is not "send a notification" — sendWebPush does that. Its
// job is the bookkeeping around it: filter by topic, delete endpoints the push
// service has retired, count transient failures, and never throw back at the bot
// run that called it. Those are what this covers.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const sendWebPush = vi.fn()
const readVapidKeys = vi.fn()
const sendFcmPush = vi.fn()
// Rest-typed so the forwarding mock below can spread into it.
const readFcmCredentials = vi.fn((..._args: unknown[]) => null)

vi.mock('~~/server/utils/webPush', () => ({
  sendWebPush: (...args: unknown[]) => sendWebPush(...args),
  readVapidKeys: (...args: unknown[]) => readVapidKeys(...args)
}))

// The native transport is mocked for the same reason the web one is: this suite
// is about the bookkeeping around a send, not about either wire format.
vi.mock('~~/server/utils/fcmPush', () => ({
  sendFcmPush: (...args: unknown[]) => sendFcmPush(...args),
  readFcmCredentials: (...args: unknown[]) => readFcmCredentials(...args)
}))

const { pushToUser, MAX_PUSH_FAILURES } = await import('~~/server/utils/pushSender')

interface Row {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  failure_count: number
}

/** Minimal PostgREST stand-in: records what was asked for and what was written,
 *  which is the whole surface this module touches. */
function fakeSupabase(rows: Row[], preferences: Record<string, boolean> = {}, preferenceError: unknown = null) {
  const calls = {
    topics: [] as string[][],
    deleted: [] as string[],
    updates: [] as { patch: Record<string, unknown>, ids: string[] }[]
  }

  const client = {
    from() {
      return {
        select() {
          const builder = {
            eq: () => builder,
            contains: (_col: string, values: string[]) => {
              calls.topics.push(values)
              return builder
            },
            maybeSingle: () => Promise.resolve({ data: { preferences }, error: preferenceError }),
            limit: () => Promise.resolve({ data: rows, error: null })
          }
          return builder
        },
        delete() {
          return {
            in: (_col: string, ids: string[]) => {
              calls.deleted.push(...ids)
              return Promise.resolve({ error: null })
            }
          }
        },
        update(patch: Record<string, unknown>) {
          return {
            in: (_col: string, ids: string[]) => {
              calls.updates.push({ patch, ids })
              return Promise.resolve({ error: null })
            },
            eq: (_col: string, id: string) => {
              calls.updates.push({ patch, ids: [id] })
              return Promise.resolve({ error: null })
            }
          }
        }
      }
    }
  }
  return { client: client as never, calls }
}

function row(id: string, failure_count = 0): Row {
  return { id, endpoint: `https://push.example.com/${id}`, p256dh: 'p', auth: 'a', failure_count }
}

beforeEach(() => {
  sendWebPush.mockReset()
  readVapidKeys.mockReset()
  readVapidKeys.mockReturnValue({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:t@x' })
})

describe('pushToUser', () => {
  it('does not deliver an opted-out category even on a subscribed device', async () => {
    const { client } = fakeSupabase([row('a')], { messages: false })
    const result = await pushToUser(client, 'user-1', { title: 'Message', topic: 'messages', category: 'messages' })
    expect(result.reason).toBe('disabled')
    expect(sendWebPush).not.toHaveBeenCalled()
  })
  it('distinguishes unavailable preferences from an opt-out so durable jobs can retry', async () => {
    const { client } = fakeSupabase([row('a')], {}, { message: 'database unavailable' })
    const result = await pushToUser(client, 'user-1', { title: 'Message', topic: 'messages' })
    expect(result.reason).toBe('preferencesUnavailable')
    expect(sendWebPush).not.toHaveBeenCalled()
  })
  it('skips silently when the deployment has no VAPID keys', async () => {
    // Most dev machines. Push being unconfigured is a normal state, not an error
    // the bot run should hear about.
    readVapidKeys.mockReturnValue(null)
    const { client } = fakeSupabase([row('a')])
    const summary = await pushToUser(client, 'user-1', { title: 'Hi', topic: 'alerts' })
    expect(summary.skipped).toBe(true)
    expect(sendWebPush).not.toHaveBeenCalled()
  })

  it('does not send when the title normalizes away to nothing', async () => {
    const { client } = fakeSupabase([row('a')])
    const summary = await pushToUser(client, 'user-1', { title: '   ', topic: 'alerts' })
    expect(summary).toMatchObject({ skipped: false, sent: 0 })
    expect(sendWebPush).not.toHaveBeenCalled()
  })

  it('filters subscriptions to the message topic', async () => {
    // A device that turned community pushes off must not get one because the
    // sender forgot to filter.
    const { client, calls } = fakeSupabase([row('a')])
    sendWebPush.mockResolvedValue({ ok: true, status: 201, expired: false })
    await pushToUser(client, 'user-1', { title: 'Hi', topic: 'community' })
    expect(calls.topics).toEqual([['community']])
  })

  it('sends to every matching subscription and stamps the successes', async () => {
    const { client, calls } = fakeSupabase([row('a'), row('b')])
    sendWebPush.mockResolvedValue({ ok: true, status: 201, expired: false })

    const summary = await pushToUser(client, 'user-1', { title: 'BTC alert', topic: 'alerts' })

    expect(summary).toMatchObject({ sent: 2, failed: 0, removed: 0, skipped: false })
    expect(sendWebPush).toHaveBeenCalledTimes(2)
    // Success resets the failure counter — a phone that was off for a week and
    // came back must not stay one strike from retirement.
    const reset = calls.updates.find(u => u.patch.failure_count === 0)
    expect(reset?.ids.sort()).toEqual(['a', 'b'])
  })

  it('deletes endpoints the push service says are gone', async () => {
    const { client, calls } = fakeSupabase([row('gone'), row('live')])
    sendWebPush.mockImplementation((_k: unknown, sub: Row) =>
      Promise.resolve(
        sub.id === 'gone'
          ? { ok: false, status: 410, expired: true }
          : { ok: true, status: 201, expired: false }
      )
    )

    const summary = await pushToUser(client, 'user-1', { title: 'Hi', topic: 'alerts' })

    expect(summary).toMatchObject({ sent: 1, removed: 1 })
    expect(calls.deleted).toEqual(['gone'])
  })

  it('counts a transient failure instead of deleting the row', async () => {
    const { client, calls } = fakeSupabase([row('a', 2)])
    sendWebPush.mockResolvedValue({ ok: false, status: 503, expired: false })

    const summary = await pushToUser(client, 'user-1', { title: 'Hi', topic: 'alerts' })

    expect(summary).toMatchObject({ sent: 0, failed: 1, removed: 0 })
    expect(calls.deleted).toEqual([])
    expect(calls.updates[0]?.patch.failure_count).toBe(3)
  })

  it('retires a subscription that has failed too many times', async () => {
    // Otherwise a permanently dead endpoint is retried on every single bot run,
    // forever.
    const { client, calls } = fakeSupabase([row('a', MAX_PUSH_FAILURES - 1)])
    sendWebPush.mockResolvedValue({ ok: false, status: 500, expired: false })

    const summary = await pushToUser(client, 'user-1', { title: 'Hi', topic: 'alerts' })

    expect(summary.removed).toBe(1)
    expect(calls.deleted).toEqual(['a'])
  })

  it('sends the normalized payload, not the raw input', async () => {
    const { client } = fakeSupabase([row('a')])
    sendWebPush.mockResolvedValue({ ok: true, status: 201, expired: false })

    await pushToUser(client, 'user-1', {
      title: '  Bot  ',
      body: 'line one\nline two',
      topic: 'alerts',
      tag: 'bot:9'
    })

    const payload = JSON.parse(sendWebPush.mock.calls[0]![2] as string)
    expect(payload).toMatchObject({ title: 'Bot', body: 'line one line two', tag: 'bot:9' })
  })

  it('returns a zero summary when the account has no subscriptions', async () => {
    const { client } = fakeSupabase([])
    const summary = await pushToUser(client, 'user-1', { title: 'Hi', topic: 'alerts' })
    expect(summary).toMatchObject({ sent: 0, failed: 0, removed: 0, skipped: false })
    expect(sendWebPush).not.toHaveBeenCalled()
  })
})
