import type { DataItem, DataSessionInfo, DataUpdate } from './contracts'
import { itemId } from './contracts'
import type { DurableCheckpoint, PersistenceSnapshot } from '~/widgets/mobilePersistence/journal'

export interface SharedJournalBatch { id: string; updates: DataUpdate[]; attempted: boolean }
export interface SharedJournalRecord {
  schema: 2
  ownerId: string
  widgetId: string
  sessionId: string
  sourceWidgetId: string | null
  sequence: number
  initialized: true
  /** Last server-authorized source, membership and acknowledged data. */
  snapshot: DataSessionInfo
  /** The data the widget sees, including every durable local batch. */
  items: DataItem[]
  pending: SharedJournalBatch[]
  lease?: { id: string; expiresAt: number }
  conflict?: { items: DataItem[]; message: string }
  failure?: { kind: 'network' | 'auth' | 'fatal'; message: string }
}
/** Same atomic storage protocol as the personal journal; schema two is kept in
 *  a separate owner/session scope and never parsed as a personal record. */
export interface SharedJournalStorage {
  read: (ownerId: string, widgetId: string) => Promise<SharedJournalRecord | null>
  compareAndSet: (ownerId: string, widgetId: string, expectedSequence: number | null, next: SharedJournalRecord) => Promise<boolean>
}
// Keep the storage shape in step without treating schema-one records as schema two.
export const sharedJournalScope = (sessionId: string) => 'shared-data:' + sessionId
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
function sameValue(left: unknown, right: unknown): boolean {
  const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, sort(child)])) : value
  return JSON.stringify(sort(left)) === JSON.stringify(sort(right))
}
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_PENDING_BATCHES = 1000
export const SHARED_JOURNAL_LEASE_MS = 30_000

function validKey(key: unknown): key is string { return typeof key === 'string' && key.length > 0 && key.length <= 200 && !forbidden.has(key) }
function validUpdate(update: DataUpdate): boolean {
  return !!update && (update.kind === 'state' || update.kind === 'store') && validKey(update.key)
    && Number.isSafeInteger(update.expectedRev) && update.expectedRev >= 0
    && (update.deleted === undefined || typeof update.deleted === 'boolean')
}
function validItems(items: unknown, sessionId: string): items is DataItem[] {
  return Array.isArray(items) && items.length <= 5000 && items.every(item => item && item.session_id === sessionId
    && (item.kind === 'state' || item.kind === 'store') && validKey(item.key) && Number.isSafeInteger(item.rev) && item.rev >= 1
    && typeof item.deleted === 'boolean' && typeof item.updated_at === 'string')
    && new Set(items.map(itemId)).size === items.length
}
export function validateSharedJournalRecord(raw: unknown, ownerId: string, sessionId: string): SharedJournalRecord {
  const record = raw as SharedJournalRecord | null
  if (!record || record.schema !== 2 || record.ownerId !== ownerId || record.sessionId !== sessionId || record.widgetId !== sharedJournalScope(sessionId)
    || record.initialized !== true || !Number.isSafeInteger(record.sequence) || record.sequence < 1
    || (record.sourceWidgetId !== null && typeof record.sourceWidgetId !== 'string')
    || !record.snapshot || record.snapshot.id !== sessionId || record.snapshot.widgetId !== record.sourceWidgetId
    || typeof record.snapshot.source?.code !== 'string' || !Array.isArray(record.snapshot.members)
    || !validItems(record.snapshot.items, sessionId) || !validItems(record.items, sessionId)
    || !Array.isArray(record.pending) || record.pending.length > MAX_PENDING_BATCHES) {
    throw new Error('The saved shared data cannot be read. It has been kept for recovery.')
  }
  for (const batch of record.pending) {
    if (!batch || typeof batch.id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(batch.id) || typeof batch.attempted !== 'boolean'
      || !Array.isArray(batch.updates) || batch.updates.length < 1 || batch.updates.length > 100
      || !batch.updates.every(validUpdate) || new Set(batch.updates.map(itemId)).size !== batch.updates.length) throw new Error('The pending shared data cannot be read. It has been kept for recovery.')
  }
  if (record.lease && (typeof record.lease.id !== 'string' || !Number.isFinite(record.lease.expiresAt))) throw new Error('The shared save lease cannot be read.')
  if (record.conflict && (!validItems(record.conflict.items, sessionId) || typeof record.conflict.message !== 'string')) throw new Error('The saved shared data conflict cannot be read.')
  if (record.failure && (!['network', 'auth', 'fatal'].includes(record.failure.kind) || typeof record.failure.message !== 'string')) throw new Error('The saved shared data failure cannot be read.')
  return copy(record)
}

export function sharedPersistenceStatus(record: SharedJournalRecord): PersistenceSnapshot {
  if (record.conflict) return { status: 'conflict', message: 'Shared data changed elsewhere. Your changes are saved on this device and need review.' }
  if (record.failure && record.failure.kind !== 'network') return { status: 'error', message: record.failure.message }
  if (record.pending.length) return { status: record.lease ? 'saving' : 'pending', message: 'Saved on this device. Waiting to sync shared data.' }
  return { status: 'saved' }
}

export function equivalentSharedAck(updates: readonly DataUpdate[], items: readonly DataItem[], ownerId: string): DataItem[] | null {
  const byId = new Map(items.map(item => [itemId(item), item]))
  const rows: DataItem[] = []
  for (const update of updates) {
    const item = byId.get(itemId(update))
    if (!item || item.rev !== update.expectedRev + 1 || item.updated_by !== ownerId || item.deleted !== !!update.deleted
      || !sameValue(item.value, update.deleted ? null : update.value ?? null)) return null
    rows.push(item)
  }
  return copy(rows)
}

function project(items: readonly DataItem[], updates: readonly DataUpdate[], sessionId: string, ownerId: string, now: number, allowStale = false): DataItem[] {
  const byId = new Map(items.map(item => [itemId(item), copy(item)]))
  for (const update of updates) {
    const id = itemId(update), previous = byId.get(id)
    if (!allowStale && (previous?.rev ?? 0) !== update.expectedRev) throw new Error('data_conflict: shared changes require review')
    byId.set(id, { session_id: sessionId, kind: update.kind, key: update.key, value: update.deleted ? null : copy(update.value ?? null),
      rev: update.expectedRev + 1, deleted: !!update.deleted, updated_at: new Date(now).toISOString(), updated_by: ownerId })
  }
  return [...byId.values()]
}

export class SharedWidgetJournal {
  readonly widgetId: string
  constructor(readonly storage: SharedJournalStorage, readonly ownerId: string, readonly sessionId: string,
    private now: () => number = Date.now, private operationId: () => string = () => crypto.randomUUID()) {
    if (!ownerId || !sessionId) throw new Error('A shared save requires an authenticated viewer and session.')
    this.widgetId = sharedJournalScope(sessionId)
  }
  async read(): Promise<SharedJournalRecord | null> {
    const record = await this.storage.read(this.ownerId, this.widgetId)
    return record === null ? null : validateSharedJournalRecord(record, this.ownerId, this.sessionId)
  }
  private async change(edit: (record: SharedJournalRecord | null) => SharedJournalRecord | null): Promise<SharedJournalRecord> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = await this.read()
      const next = edit(current ? copy(current) : null)
      if (!next) { if (!current) throw new Error('Shared data has not finished loading.'); return current }
      next.sequence = (current?.sequence ?? 0) + 1
      validateSharedJournalRecord(next, this.ownerId, this.sessionId)
      if (await this.storage.compareAndSet(this.ownerId, this.widgetId, current?.sequence ?? null, next)) return next
    }
    throw new Error('Shared data is being saved in another view. Please retry.')
  }
  seed(snapshot: DataSessionInfo): Promise<SharedJournalRecord> {
    return this.change(current => {
      if (current?.pending.length) return null
      return { schema: 2, ownerId: this.ownerId, widgetId: this.widgetId, sessionId: this.sessionId, sourceWidgetId: snapshot.widgetId,
        sequence: current?.sequence ?? 1, initialized: true, snapshot: copy(snapshot), items: copy(snapshot.items), pending: [] }
    })
  }
  stage(updates: DataUpdate[]): Promise<SharedJournalRecord> {
    if (!updates.length || updates.length > 100 || !updates.every(validUpdate) || new Set(updates.map(itemId)).size !== updates.length) return Promise.reject(new Error('Invalid shared data batch (1–100 distinct keys required).'))
    const id = this.operationId()
    return this.change(record => {
      if (!record) throw new Error('Shared data has not finished loading.')
      if (record.failure && record.failure.kind !== 'network') throw new Error(record.failure.message)
      if (record.pending.length >= MAX_PENDING_BATCHES) throw new Error('The shared save queue is full. Reconnect before making more changes.')
      const before = new Map(record.items.map(item => [itemId(item), item]))
      if (updates.some(update => (before.get(itemId(update))?.rev ?? 0) !== update.expectedRev)) {
        // Preserve the proposed edit even if another frame refreshed the local
        // baseline. Its original revisions remain blocked until explicit review.
        record.conflict = { items: copy(record.snapshot.items), message: 'Shared changes require review. Nothing was overwritten.' }
      }
      record.items = project(record.items, updates, this.sessionId, this.ownerId, this.now(), true)
      record.pending.push({ id, updates: copy(updates), attempted: false })
      if (record.failure?.kind === 'network') delete record.failure
      return record
    })
  }
  async claim(leaseId: string): Promise<SharedJournalBatch | null> {
    let claimed: SharedJournalBatch | null = null
    await this.change(record => {
      claimed = null
      if (!record) throw new Error('Shared data has not finished loading.')
      if (!record.pending.length || record.conflict || (record.failure && record.failure.kind !== 'network')) return null
      if (record.lease && record.lease.id !== leaseId && record.lease.expiresAt > this.now()) return null
      record.pending[0]!.attempted = true
      record.lease = { id: leaseId, expiresAt: this.now() + SHARED_JOURNAL_LEASE_MS }
      claimed = copy(record.pending[0]!)
      return record
    })
    return claimed
  }
  acknowledge(id: string, rows: DataItem[]): Promise<SharedJournalRecord> {
    return this.change(record => {
      const head = record?.pending[0]
      if (!record || head?.id !== id) return null
      if (!equivalentSharedAck(head.updates, rows, this.ownerId)) throw new Error('The shared save acknowledgement could not be verified.')
      const baseline = new Map(record.snapshot.items.map(item => [itemId(item), item]))
      for (const row of rows) baseline.set(itemId(row), copy(row))
      record.snapshot.items = [...baseline.values()]
      record.pending.shift()
      record.items = copy(record.snapshot.items)
      for (const batch of record.pending) {
        const before = new Map(record.items.map(item => [itemId(item), item]))
        if (batch.updates.some(update => (before.get(itemId(update))?.rev ?? 0) !== update.expectedRev)) record.conflict = { items: copy(record.snapshot.items), message: 'Shared changes require review. Nothing was overwritten.' }
        record.items = project(record.items, batch.updates, this.sessionId, this.ownerId, this.now(), true)
      }
      delete record.lease; delete record.failure
      if (!record.pending.length) delete record.conflict
      return record
    })
  }
  fail(id: string, failure: SharedJournalRecord['failure'], conflict?: DataItem[]): Promise<SharedJournalRecord> {
    return this.change(record => {
      if (!record || record.pending[0]?.id !== id) return null
      delete record.lease
      if (failure) record.failure = { ...failure, message: failure.message.slice(0, 300) }
      if (conflict) record.conflict = { items: copy(conflict), message: 'Shared changes require review. Nothing was overwritten.' }
      return record
    })
  }
  /** Only the host's explicit choice may discard or rebase pending batches.
   *  The adapter supplies a fresh permission/source-checked snapshot first. */
  resolve(choice: 'local' | 'remote', snapshot: DataSessionInfo): Promise<SharedJournalRecord> {
    return this.change(record => {
      if (!record) throw new Error('Shared data has not finished loading.')
      const batches = record.pending
      record.snapshot = copy(snapshot)
      record.items = copy(snapshot.items)
      record.pending = []
      if (choice === 'local') {
        for (const batch of batches) {
          const before = new Map(record.items.map(item => [itemId(item), item]))
          const updates = batch.updates.filter(update => {
            const previous = before.get(itemId(update))
            return !previous || previous.deleted !== !!update.deleted || !sameValue(previous.value, update.deleted ? null : update.value ?? null)
          }).map(update => ({ ...copy(update), expectedRev: before.get(itemId(update))?.rev ?? 0 }))
          if (!updates.length) continue
          record.pending.push({ id: this.operationId(), attempted: false, updates })
          record.items = project(record.items, updates, this.sessionId, this.ownerId, this.now())
        }
      }
      delete record.conflict; delete record.failure; delete record.lease
      return record
    })
  }
  reauthorize(snapshot: DataSessionInfo): Promise<SharedJournalRecord> {
    return this.change(record => {
      if (!record) throw new Error('Shared data has not finished loading.')
      if (record.failure?.kind === 'fatal') return null
      record.snapshot.members = copy(snapshot.members)
      delete record.failure; delete record.lease
      return record
    })
  }
  async checkpoint(): Promise<DurableCheckpoint> {
    const record = await this.read()
    if (!record) throw new Error('Shared data has not finished loading.')
    return { durable: true, ...sharedPersistenceStatus(record) }
  }
}
