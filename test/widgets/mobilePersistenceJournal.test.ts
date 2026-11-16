// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { closeJournalStorage, indexedDbJournalStorage } from '~/widgets/mobilePersistence/indexedDb'
import { WidgetJournal, persistenceSnapshot, type JournalRecord, type JournalStorage } from '~/widgets/mobilePersistence/journal'

afterEach(closeJournalStorage)
function fixture(options: { storage?: JournalStorage; owner?: string; widget?: string; now?: () => number } = {}) {
  let operation = 0
  const instance = crypto.randomUUID()
  return new WidgetJournal(options.storage ?? indexedDbJournalStorage, options.owner ?? crypto.randomUUID(), options.widget ?? 'widget', options.now, () => `${instance}-${++operation}`)
}
const state = (value: unknown = {}, revision: string | null = null) => ({ documents: { state: { value, revision, deleted: false } } })
const firstRevision = '2026-11-16T10:00:00.000001Z'
const secondRevision = '2026-11-16T10:00:00.000002Z'

describe('durable mobile widget journal', () => {
  it('does not treat an observed tombstone as fresh absence for a coalesced pending create', async () => {
    const journal = fixture()
    const original = '2026-11-01T12:00:00Z', fresh = '2026-11-16T12:00:00Z'
    await journal.seed({ ...state(), readAt: original })
    await journal.stage('store:task', () => ({ text: 'old offline create' }))
    const originalId = (await journal.read())!.documents['store:task']!.pending[0]!.id
    await journal.seed({ ...state(), readAt: fresh, documents: { ...state().documents, 'store:task': { revision: firstRevision, deleted: true, value: null } } })
    const seeded = (await journal.read())!
    expect(seeded.readAt).toBe(original)
    expect(seeded.documents['store:task']!.pending[0]).toMatchObject({ id: originalId, expectedRevision: null, expectedAbsentAt: original })
    await journal.stage('store:task', () => ({ text: 'new coalesced intent' }))
    expect((await journal.read())!.documents['store:task']!.pending[0]).toMatchObject({ expectedRevision: null, expectedAbsentAt: original })
  })

  it('keeps the original absence proof immutable through fresh seeds and removes it after revision ACK', async () => {
    const journal = fixture()
    const original = '2026-11-01T12:00:00Z', fresh = '2026-11-16T12:00:00Z'
    await journal.seed({ ...state(), readAt: original })
    await journal.stage('state', () => ({ draft: 'original' }))
    const head = await journal.claim('state', 'view')
    await journal.seed({ ...state(), readAt: fresh })
    expect((await journal.read())!.documents.state!.pending[0]).toMatchObject({ id: head!.id, expectedRevision: null, expectedAbsentAt: original })
    await journal.stage('state', () => ({ draft: 'new intent' }))
    expect((await journal.read())!.documents.state!.pending[1]).toMatchObject({ expectedAbsentAt: fresh })
    await journal.acknowledge('state', head!.id, firstRevision)
    const successor = (await journal.read())!.documents.state!.pending[0]!
    expect(successor.expectedRevision).toBe(firstRevision)
    expect(successor).not.toHaveProperty('expectedAbsentAt')
  })

  it('refreshes only the explicitly reviewed absent document, preserving legacy pending data', async () => {
    const journal = fixture()
    await journal.seed(state())
    await journal.stage('store:reviewed', () => ({ draft: 'legacy local change' }))
    const head = await journal.claim('store:reviewed', 'view')
    expect(head).not.toHaveProperty('expectedAbsentAt')
    const observedAt = '2026-11-16T12:00:00Z'
    await journal.fail('store:reviewed', head!.id, undefined, { revision: null, deleted: true, value: null, observedAt })
    await journal.resolveConflicts('local')
    await journal.stage('store:unreviewed', () => ({ other: 'must remain held' }))
    const record = (await journal.read())!
    expect(record.readAt).toBeUndefined()
    expect(record.documents['store:reviewed']!.pending[0]).toMatchObject({ value: { draft: 'legacy local change' }, expectedAbsentAt: observedAt })
    expect(record.documents['store:unreviewed']!.pending[0]).not.toHaveProperty('expectedAbsentAt')
  })

  it('restores accepted tasks, settings and drafts after every connection handle is lost', async () => {
    const journal = fixture()
    await journal.seed(state({ tasks: [], draft: '', theme: 'auto' }))
    await journal.stage('state', () => ({ tasks: [{ id: 'task', done: true }], draft: 'unfinished note', theme: 'dark' }))
    await journal.stage('store:preferences', () => ({ sort: 'date', selected: ['a', 'b'] }))
    expect(await journal.checkpoint()).toMatchObject({ durable: true, status: 'pending' })
    await closeJournalStorage()
    const reopened = fixture({ owner: journal.ownerId, widget: journal.widgetId })
    expect((await reopened.read())?.documents.state?.value).toEqual({ tasks: [{ id: 'task', done: true }], draft: 'unfinished note', theme: 'dark' })
    expect((await reopened.read())?.documents['store:preferences']?.value).toEqual({ sort: 'date', selected: ['a', 'b'] })
  })

  it('does not initialize defaults before an authoritative snapshot is available', async () => {
    const journal = fixture()
    await expect(journal.stage('state', () => ({ empty: true }))).rejects.toThrow('not finished loading')
    expect(await journal.read()).toBeNull()
    await expect(journal.checkpoint()).rejects.toThrow('not finished loading')
  })

  it('keeps an immutable in-flight operation and coalesces only its unsent successor', async () => {
    const journal = fixture()
    await journal.seed(state({ text: 'initial' }, firstRevision))
    await journal.stage('state', () => ({ text: 'sent' }))
    const sent = await journal.claim('state', 'first-view')
    await journal.stage('state', () => ({ text: 'second' }))
    await journal.stage('state', () => ({ text: 'latest' }))
    const pending = (await journal.read())!.documents.state!.pending
    expect(pending).toHaveLength(2)
    expect(pending[0]).toEqual(sent)
    expect(pending[1]).toMatchObject({ value: { text: 'latest' }, attempted: false })
    await journal.acknowledge('state', sent!.id, secondRevision)
    expect((await journal.read())!.documents.state).toMatchObject({ value: { text: 'latest' }, pending: [{ expectedRevision: secondRevision }] })
    expect(await journal.claim('state', 'first-view')).toMatchObject({ value: { text: 'latest' }, expectedRevision: secondRevision })
  })

  it('retries the identical operation after a crash, including a lost server response', async () => {
    let now = 100
    const journal = fixture({ now: () => now })
    await journal.seed(state({}, firstRevision))
    await journal.stage('state', () => ({ value: 1 }))
    const sent = await journal.claim('state', 'old-process')
    const reopened = fixture({ owner: journal.ownerId, widget: journal.widgetId, now: () => now })
    expect(await reopened.claim('state', 'new-process')).toBeNull()
    now += 30_001
    expect(await reopened.claim('state', 'new-process')).toEqual(sent)
    await reopened.acknowledge('state', sent!.id, secondRevision)
    expect(await reopened.checkpoint()).toEqual({ durable: true, status: 'saved' })
    // A duplicate late ack cannot remove a newer edit.
    await reopened.stage('state', () => ({ value: 2 }))
    await reopened.acknowledge('state', sent!.id, secondRevision)
    expect((await reopened.read())!.documents.state!.pending).toHaveLength(1)
  })

  it('protects local edits from stale cached payloads and newer bootstrap snapshots', async () => {
    const journal = fixture()
    await journal.seed(state({ input: 'cloud' }, firstRevision))
    await journal.stage('state', () => ({ input: 'local' }))
    await journal.seed(state({ input: 'remote' }, secondRevision))
    expect((await journal.read())!.documents.state!.value).toEqual({ input: 'local' })
    const sent = await journal.claim('state', 'view')
    await journal.acknowledge('state', sent!.id, secondRevision)
    await journal.seed(state({ input: 'stale' }, firstRevision))
    expect((await journal.read())!.documents.state!.value).toEqual({ input: 'local' })
  })

  it('preserves both sides of a conflict until the user chooses explicitly', async () => {
    const journal = fixture()
    await journal.seed(state({ text: 'base' }, firstRevision))
    await journal.stage('state', () => ({ text: 'on this phone' }))
    const sent = await journal.claim('state', 'view')
    const remote = { value: { text: 'on another device' }, deleted: false, revision: secondRevision }
    const conflicted = await journal.fail('state', sent!.id, undefined, remote)
    expect(persistenceSnapshot(conflicted).status).toBe('conflict')
    expect(await journal.claim('state', 'view')).toBeNull()
    expect(conflicted.documents.state!.value).toEqual({ text: 'on this phone' })
    expect(conflicted.documents.state!.conflict).toEqual(remote)
    const resolved = await journal.resolveConflicts('local')
    expect(resolved.documents.state!.pending[0]).toMatchObject({ expectedRevision: secondRevision, value: { text: 'on this phone' }, attempted: false })
    expect(resolved.documents.state!.pending[0]!.id).not.toBe(sent!.id)
  })

  it('accepts the remote version only through an explicit conflict resolution', async () => {
    const journal = fixture()
    await journal.seed(state())
    await journal.stage('store:task', () => ({ done: false }))
    const sent = await journal.claim('store:task', 'view')
    await journal.fail('store:task', sent!.id, undefined, { revision: secondRevision, deleted: true, value: null })
    await journal.resolveConflicts('remote')
    const doc = (await journal.read())!.documents['store:task']!
    expect(doc).toMatchObject({ deleted: true, value: null, pending: [] })
  })

  it('atomically merges independent edits from two views using local compare-and-set', async () => {
    const first = fixture()
    await first.seed(state({ a: 0, b: 0 }))
    const second = fixture({ owner: first.ownerId, widget: first.widgetId })
    await Promise.all([
      first.stage('state', value => ({ ...value as object, a: 1 })),
      second.stage('state', value => ({ ...value as object, b: 2 }))
    ])
    expect((await first.read())!.documents.state!.value).toEqual({ a: 1, b: 2 })
    expect((await first.read())!.documents.state!.pending).toHaveLength(1)
  })

  it('isolates accounts and widget identities even when names match', async () => {
    const first = fixture({ owner: 'owner-a', widget: 'same-widget' })
    await first.seed(state({ text: 'private' }))
    expect(await fixture({ owner: 'owner-b', widget: 'same-widget' }).read()).toBeNull()
    expect(await fixture({ owner: 'owner-a', widget: 'another-widget' }).read()).toBeNull()
  })

  it('rejects disk failures without claiming a save or clearing accepted data', async () => {
    const original = fixture()
    await original.seed(state({ text: 'accepted' }))
    const failing: JournalStorage = { read: original.storage.read, async compareAndSet() { throw new Error('Disk full') } }
    const journal = fixture({ storage: failing, owner: original.ownerId, widget: original.widgetId })
    await expect(journal.stage('state', () => ({ text: 'new' }))).rejects.toThrow('Disk full')
    expect((await original.read())!.documents.state!.value).toEqual({ text: 'accepted' })
  })

  it('keeps malformed stored data instead of overwriting it with defaults', async () => {
    const corrupt = { schema: 42, sequence: 1 } as unknown as JournalRecord
    let wrote = false
    const journal = fixture({ storage: { async read() { return corrupt }, async compareAndSet() { wrote = true; return true } } })
    await expect(journal.seed(state())).rejects.toThrow('kept for recovery')
    expect(wrote).toBe(false)
  })
})
