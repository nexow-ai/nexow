// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ configured: true, push: vi.fn() }))
vi.mock('~~/server/utils/fcmPush', () => ({ readFcmCredentials: () => mocks.configured ? {} : null }))
vi.mock('~~/server/utils/webPush', () => ({ readVapidKeys: () => null }))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: mocks.push }))
import { deliverNotificationPushOutbox } from '~~/server/utils/notificationPushOutbox'

function queue(rows: unknown[]) {
  const writes: { patch: unknown; filters: unknown[] }[] = []
  return {
    writes,
    rpc: vi.fn(async () => ({ data: rows, error: null })),
    from: vi.fn(() => ({ update: (patch: unknown) => {
      const write = { patch, filters: [] as unknown[] }; writes.push(write)
      const chain = { eq: (field: string, value: unknown) => { write.filters.push([field, value]); return chain },
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve) }
      return chain
    } }))
  }
}
const row = { id: 'event-1', user_id: 'owner', attempts: 1, category: 'messages', title: 'New message', url: '/?account=messages', data: { peerId: 'peer' } }
beforeEach(() => {
  mocks.configured = true
  mocks.push.mockReset().mockResolvedValue({ sent: 1, failed: 0, removed: 0, skipped: false })
})
describe('notification push outbox', () => {
  it('keeps pending events when no transport is configured', async () => {
    mocks.configured = false
    const db = queue([row])
    expect(await deliverNotificationPushOutbox(db as never)).toMatchObject({ skipped: true })
    expect(db.rpc).not.toHaveBeenCalled()
  })
  it('delivers a leased event with a stable collapse ID and acknowledges only that lease attempt', async () => {
    const db = queue([row])
    expect(await deliverNotificationPushOutbox(db as never, () => 1000)).toMatchObject({ delivered: 1 })
    expect(mocks.push).toHaveBeenCalledWith(db, 'owner', expect.objectContaining({ category: 'messages', tag: 'nexow-event-1', data: { peerId: 'peer' } }))
    expect(db.writes[0]).toMatchObject({ patch: { delivered_at: new Date(1000).toISOString() }, filters: [['id', 'event-1'], ['attempts', 1]] })
  })
  it.each(['preferencesUnavailable', 'notConfigured'])('retries unavailable delivery (%s) without losing the event', async reason => {
    mocks.push.mockResolvedValue({ sent: 0, failed: 0, skipped: true, reason })
    const db = queue([row])
    expect(await deliverNotificationPushOutbox(db as never, () => 1000)).toMatchObject({ deferred: 1, delivered: 0 })
    expect(db.writes[0]!.patch).toMatchObject({ lease_until: null, available_at: new Date(61_000).toISOString() })
  })
  it('consumes an explicit preference opt-out without affecting the inbox', async () => {
    mocks.push.mockResolvedValue({ sent: 0, failed: 0, skipped: true, reason: 'disabled' })
    const db = queue([row])
    expect(await deliverNotificationPushOutbox(db as never, () => 1000)).toMatchObject({ delivered: 1, deferred: 0 })
    expect(db.from).toHaveBeenCalledWith('notification_push_outbox')
  })
})
