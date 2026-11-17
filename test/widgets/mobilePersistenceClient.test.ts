// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobilePersistenceClient } from '~/widgets/mobilePersistence/client'
import { closeJournalStorage } from '~/widgets/mobilePersistence/indexedDb'
const clients: MobilePersistenceClient[] = []
type Request = NonNullable<ConstructorParameters<typeof MobilePersistenceClient>[0]['request']>
afterEach(async () => { clients.splice(0).forEach(client => client.dispose()); await closeJournalStorage() })
const revision = (i: number) => `2026-11-16T10:00:00.00000${i}Z`
const READ_AT = '2026-11-16T10:00:00Z'
const payload = () => ({ persistenceLoaded: true as const, readAt: READ_AT, stateRevision: revision(1), storeRevisions: {}, state: { input: '', done: false }, storeItems: [] })
function fixture(options: Partial<ConstructorParameters<typeof MobilePersistenceClient>[0]> = {}) {
  const client = new MobilePersistenceClient({ ownerId: crypto.randomUUID(), widgetId: 'widget', token: () => 'owner-token', assertCurrent() {}, native: false, ...options })
  clients.push(client)
  return client
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }

describe('widget persistence runtime transport', () => {
  it('transports the server snapshot absence proof unchanged for a new store key', async () => {
    const request = vi.fn<Request>(async (_path, options) => {
      expect(options.body).toMatchObject({ expectedRevision: null, expectedAbsentAt: READ_AT })
      return { operationId: options.body.operationId as string, revision: revision(2) }
    })
    const client = fixture({ request })
    await client.prepare(payload())
    await client.store('put', 'new-key', { text: 'saved' })
    await client.flushCloud()
    expect((await client.read()).readAt).toBe(READ_AT)
  })
  it('acknowledges store edits locally without waiting for a network and restores them offline', async () => {
    const request = vi.fn<Request>(async () => { throw new Error('offline') })
    const first = fixture({ request })
    await first.prepare(payload())
    expect(await first.store('put', 'tasks', [{ title: 'Saved task', done: true }])).toBe(true)
    expect(request).not.toHaveBeenCalled()
    expect(await first.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
    await expect(first.flushCloud()).rejects.toThrow('Waiting to sync')
    first.dispose()
    const reopened = fixture({ ownerId: first.journal.ownerId, request })
    await reopened.prepare(payload())
    expect(await reopened.store('get', 'tasks')).toEqual([{ title: 'Saved task', done: true }])
    expect((await reopened.read()).documents['store:tasks']!.pending).toHaveLength(1)
  })

  it('retries a lost acknowledgment with exactly the same id and payload after restart', async () => {
    const sent: unknown[] = []
    const request = vi.fn<Request>(async (_path, options) => {
      sent.push(options.body)
      if (sent.length === 1) throw new Error('response lost after server commit')
      return { operationId: options.body.operationId as string, revision: revision(2) }
    })
    const first = fixture({ request })
    await first.prepare(payload())
    await first.stageState({ input: 'survives a crash' })
    await first.sync()
    first.dispose()
    const reopened = fixture({ ownerId: first.journal.ownerId, request })
    await reopened.prepare()
    await reopened.flushCloud()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect(await reopened.checkpoint()).toEqual({ durable: true, status: 'saved' })
  })

  it('keeps a newer edit while its predecessor is awaiting its server acknowledgment', async () => {
    const sent = deferred<void>()
    const firstReply = deferred<{ operationId: string; revision: string }>()
    let headId = ''
    const request = vi.fn<Request>(async (_path, options) => {
      if (request.mock.calls.length === 1) { headId = options.body.operationId as string; sent.resolve(); return firstReply.promise }
      expect(options.body.expectedRevision).toBe(revision(2))
      expect(options.body.state).toEqual({ input: 'second', done: false })
      return { operationId: options.body.operationId as string, revision: revision(3) }
    })
    const client = fixture({ request })
    await client.prepare(payload())
    await client.stageState({ input: 'first' })
    const syncing = client.sync()
    await sent.promise
    await client.stageState({ input: 'second' })
    firstReply.resolve({ operationId: headId, revision: revision(2) })
    await syncing
    expect(request).toHaveBeenCalledTimes(2)
    expect((await client.read()).documents.state!.value).toEqual({ input: 'second', done: false })
    expect(await client.checkpoint()).toMatchObject({ status: 'saved' })
  })

  it('preserves cloud and local versions without retrying a conflict automatically', async () => {
    const request = vi.fn<Request>(async (_path, options) => {
      if (request.mock.calls.length === 1) throw {
        statusCode: 409,
        data: { data: { code: 'widget_data_conflict', operationId: options.body.operationId, document: { value: { input: 'remote', done: false }, deleted: false, revision: revision(2) } } }
      }
      expect(options.body.expectedRevision).toBe(revision(2))
      return { operationId: options.body.operationId as string, revision: revision(3) }
    })
    const client = fixture({ request })
    await client.prepare(payload())
    await client.stageState({ input: 'local' })
    await client.sync()
    expect(client.snapshot().status).toBe('conflict')
    await client.sync()
    expect(request).toHaveBeenCalledTimes(1)
    expect((await client.read()).documents.state!.value).toEqual({ input: 'local', done: false })
    await client.resolve('local')
    await client.flushCloud()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('never confirms a receipt in a replaced account context', async () => {
    const sent = deferred<void>(), reply = deferred<{ operationId: string; revision: string }>()
    let active = true, id = ''
    const request = vi.fn<Request>(async (_path, options) => { id = options.body.operationId as string; sent.resolve(); return reply.promise })
    const client = fixture({ request, assertCurrent() { if (!active) throw new Error('Account changed') } })
    await client.prepare(payload())
    await client.stageState({ input: 'private A' })
    const syncing = client.sync()
    await sent.promise
    active = false
    reply.resolve({ operationId: id, revision: revision(2) })
    await expect(syncing).rejects.toThrow('Account changed')
    expect((await client.journal.read())!.documents.state!.pending[0]!.id).toBe(id)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('blocks incomplete bootstrap payloads without replacing saved data', async () => {
    const client = fixture()
    await client.prepare(payload())
    await client.stageState({ input: 'retained' })
    await expect(client.prepare({ ...payload(), storeItems: [{ key: 'missing-revision', value: 3, widgetId: 'widget', updatedAt: 1 }] })).rejects.toThrow('revision is missing')
    expect((await client.read()).documents.state!.value).toEqual({ input: 'retained', done: false })
  })
})
