import type { MobileWidgetDocument } from '../mobilePersistenceContract'

/** Versioned on-device data. Credentials never belong in this record. The native
 * app and browser fallback use this exact format and the same revision rules. */
export interface JournalMutation {
  id: string
  value: unknown
  deleted: boolean
  expectedRevision: string | null
  expectedAbsentAt?: string
  attempted: boolean
}
export interface JournalDocument {
  remote: MobileWidgetDocument
  value: unknown
  deleted: boolean
  updatedAt: number
  pending: JournalMutation[]
  lease?: { id: string; expiresAt: number }
  conflict?: MobileWidgetDocument
  failure?: { kind: 'network' | 'auth' | 'fatal'; message: string }
}
export interface JournalRecord {
  schema: 1
  ownerId: string
  widgetId: string
  sequence: number
  initialized: true
  readAt?: string
  documents: Record<string, JournalDocument>
}
export interface JournalStorage {
  read(ownerId: string, widgetId: string): Promise<JournalRecord | null>
  /** Resolve only after the write is durable. Never silently degrade to RAM. */
  compareAndSet(ownerId: string, widgetId: string, expectedSequence: number | null, next: JournalRecord): Promise<boolean>
}
export type PersistenceStatus = 'saved' | 'pending' | 'saving' | 'error' | 'conflict'
export interface PersistenceSnapshot { status: PersistenceStatus; message?: string }
export interface DurableCheckpoint extends PersistenceSnapshot { durable: true }
export interface JournalSeed { documents: Record<string, MobileWidgetDocument>; readAt?: string }
export const JOURNAL_LEASE_MS = 30_000

export function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function persistenceSnapshot(record: JournalRecord): PersistenceSnapshot {
  const documents = Object.values(record.documents)
  if (documents.some(doc => doc.conflict)) return { status: 'conflict', message: 'Changes from another device need review. Your changes are saved on this device.' }
  const failure = documents.find(doc => doc.failure?.kind === 'auth' || doc.failure?.kind === 'fatal')?.failure
  if (failure) return { status: 'error', message: failure.message }
  if (documents.some(doc => doc.pending.length)) {
    return { status: documents.some(doc => doc.lease) ? 'saving' : 'pending', message: 'Saved on this device. Waiting to sync.' }
  }
  return { status: 'saved' }
}

function validRevision(revision: unknown): revision is string | null {
  return revision === null || (typeof revision === 'string' && !!revision && revision.length <= 128)
}
function validObservedTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
}
function validDocumentId(id: string): boolean {
  return id === 'state' || (id.startsWith('store:') && id.length > 6 && id.length <= 206)
}
/** Reject corrupt/incompatible data instead of replacing it with empty defaults. */
export function validateJournalRecord(raw: unknown, ownerId: string, widgetId: string): JournalRecord {
  const record = raw as JournalRecord | null
  if (!record || record.schema !== 1 || record.ownerId !== ownerId || record.widgetId !== widgetId
    || !Number.isSafeInteger(record.sequence) || record.sequence < 1 || record.initialized !== true
    || !record.documents || typeof record.documents !== 'object' || Array.isArray(record.documents)
    || (record.readAt !== undefined && !validObservedTime(record.readAt))) {
    throw new Error('The saved widget data cannot be read. It has been kept for recovery.')
  }
  for (const [id, doc] of Object.entries(record.documents)) {
    if (!validDocumentId(id) || !doc || !doc.remote || !validRevision(doc.remote.revision)
      || typeof doc.remote.deleted !== 'boolean' || typeof doc.deleted !== 'boolean'
      || !Number.isFinite(doc.updatedAt) || !Array.isArray(doc.pending) || doc.pending.length > 2) {
      throw new Error('The saved widget data is incomplete. It has been kept for recovery.')
    }
    for (const op of doc.pending) {
      if (!op || typeof op.id !== 'string' || !op.id || op.id.length > 128
        || !validRevision(op.expectedRevision) || typeof op.attempted !== 'boolean' || typeof op.deleted !== 'boolean'
        || (op.expectedAbsentAt !== undefined && (op.expectedRevision !== null || !validObservedTime(op.expectedAbsentAt)))) {
        throw new Error('The pending widget changes cannot be read. They have been kept for recovery.')
      }
    }
    if (doc.conflict && (!validRevision(doc.conflict.revision) || typeof doc.conflict.deleted !== 'boolean'
      || (doc.conflict.observedAt !== undefined && !validObservedTime(doc.conflict.observedAt)))) {
      throw new Error('The saved widget conflict cannot be read.')
    }
    if (doc.lease && (typeof doc.lease.id !== 'string' || !Number.isFinite(doc.lease.expiresAt))) throw new Error('The widget save lease cannot be read.')
  }
  if (!Object.hasOwn(record.documents, 'state')) throw new Error('The saved widget state is missing. It has been kept for recovery.')
  return jsonCopy(record)
}

/** Atomic local changes precede every successful SDK acknowledgment. No network
 * request, unmount event or debounce is necessary to preserve an accepted edit. */
export class WidgetJournal {
  constructor(
    readonly storage: JournalStorage,
    readonly ownerId: string,
    readonly widgetId: string,
    private now: () => number = Date.now,
    private operationId: () => string = () => crypto.randomUUID()
  ) {
    if (!ownerId || !widgetId) throw new Error('A widget save requires an account and widget identity.')
  }

  async read(): Promise<JournalRecord | null> {
    const record = await this.storage.read(this.ownerId, this.widgetId)
    return record === null ? null : validateJournalRecord(record, this.ownerId, this.widgetId)
  }

  private async change(edit: (record: JournalRecord | null) => JournalRecord | null): Promise<JournalRecord> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = await this.read()
      const next = edit(current ? jsonCopy(current) : null)
      if (!next) {
        if (!current) throw new Error('Widget data has not finished loading.')
        return current
      }
      next.sequence = (current?.sequence ?? 0) + 1
      validateJournalRecord(next, this.ownerId, this.widgetId)
      if (await this.storage.compareAndSet(this.ownerId, this.widgetId, current?.sequence ?? null, next)) return next
    }
    throw new Error('The widget is being changed in another view. Please try again.')
  }

  /** A seed is permitted only after a successful authoritative read (or a
   * previously authorized offline payload). Pending local edits always win. */
  seed(seed: JournalSeed): Promise<JournalRecord> {
    if (!Object.hasOwn(seed.documents, 'state')) return Promise.reject(new Error('Widget state has not finished loading.'))
    return this.change(current => {
      const record: JournalRecord = current ?? { schema: 1, ownerId: this.ownerId, widgetId: this.widgetId, sequence: 1, initialized: true, documents: {} }
      let changed = !current
      // A pending absent baseline may now have a row (including an old
      // tombstone). Keep its original proof; a fresh global timestamp must not
      // turn a coalesced successor into a claim that this row was absent.
      const contradictedAbsence = Object.entries(record.documents).some(([id, doc]) => doc.pending.length
        && doc.remote.revision === null && typeof seed.documents[id]?.revision === 'string')
      if (seed.readAt !== undefined) {
        if (!validObservedTime(seed.readAt)) throw new Error('Invalid widget data snapshot time.')
        if (!contradictedAbsence && (!record.readAt || Date.parse(seed.readAt) > Date.parse(record.readAt))) { record.readAt = seed.readAt; changed = true }
      }
      for (const [id, remote] of Object.entries(seed.documents)) {
        if (!validDocumentId(id) || !validRevision(remote.revision) || typeof remote.deleted !== 'boolean') throw new Error('Invalid widget data snapshot.')
        const existing = record.documents[id]
        if (existing?.pending.length) continue
        // Cached HTML/bootstrap data must not roll an acknowledged document back.
        if (existing?.remote.revision && (!remote.revision || remote.revision < existing.remote.revision)) continue
        if (existing && equal(existing.remote, remote)) continue
        record.documents[id] = { remote: jsonCopy(remote), value: jsonCopy(remote.value), deleted: remote.deleted, updatedAt: this.now(), pending: [] }
        changed = true
      }
      return changed ? record : null
    })
  }

  stage(id: string, update: (current: unknown) => unknown, deleted = false, options: { retryRejected?: boolean } = {}): Promise<JournalRecord> {
    if (!validDocumentId(id)) return Promise.reject(new Error('Invalid widget data key.'))
    const mutationId = this.operationId()
    return this.change(record => {
      if (!record) throw new Error('Widget data has not finished loading.')
      const doc = record.documents[id] ?? { remote: { revision: null, deleted: true, value: null }, value: null, deleted: true, updatedAt: this.now(), pending: [] }
      const value = deleted ? null : jsonCopy(update(jsonCopy(doc.value)))
      const rejected = doc.failure?.kind === 'fatal'
      if (doc.deleted === deleted && equal(doc.value, value) && !(rejected && options.retryRejected)) return null
      const mutation: JournalMutation = { id: mutationId, value, deleted, expectedRevision: doc.remote.revision, attempted: false }
      if (mutation.expectedRevision === null && record.readAt) mutation.expectedAbsentAt = record.readAt
      const head = doc.pending[0]
      // Once sent, a head is immutable: a lost response must be retried with the
      // same operation id and payload. Only its unsent successor is coalesced.
      // A definitive validation refusal did not commit. A new explicit intent
      // may replace that refused payload; uncertain/network failures must retry
      // the identical immutable head instead.
      doc.pending = head?.attempted && !rejected ? [head, mutation] : [mutation]
      doc.value = value
      doc.deleted = deleted
      doc.updatedAt = this.now()
      delete doc.failure
      record.documents[id] = doc
      return record
    })
  }

  async claim(id: string, leaseId: string): Promise<JournalMutation | null> {
    let claimed: JournalMutation | null = null
    await this.change(record => {
      claimed = null
      if (!record) throw new Error('Widget data has not finished loading.')
      const doc = record.documents[id]
      if (!doc?.pending.length || doc.conflict || doc.failure?.kind === 'auth' || doc.failure?.kind === 'fatal') return null
      if (doc.lease && doc.lease.expiresAt > this.now() && doc.lease.id !== leaseId) return null
      const head = doc.pending[0]!
      head.attempted = true
      doc.lease = { id: leaseId, expiresAt: this.now() + JOURNAL_LEASE_MS }
      claimed = jsonCopy(head)
      return record
    })
    return claimed
  }

  acknowledge(id: string, operationId: string, revision: string): Promise<JournalRecord> {
    if (!validRevision(revision) || revision === null) return Promise.reject(new Error('The widget save acknowledgment has no revision.'))
    return this.change(record => {
      const doc = record?.documents[id], head = doc?.pending[0]
      if (!record || !doc || head?.id !== operationId) return null
      doc.remote = { revision, value: jsonCopy(head.value), deleted: head.deleted }
      doc.pending.shift()
      if (doc.pending[0]) { doc.pending[0].expectedRevision = revision; delete doc.pending[0].expectedAbsentAt }
      else { doc.value = jsonCopy(head.value); doc.deleted = head.deleted }
      delete doc.lease
      delete doc.conflict
      delete doc.failure
      return record
    })
  }

  fail(id: string, operationId: string, failure: JournalDocument['failure'], conflict?: MobileWidgetDocument): Promise<JournalRecord> {
    return this.change(record => {
      const doc = record?.documents[id]
      if (!record || !doc || doc.pending[0]?.id !== operationId) return null
      delete doc.lease
      if (failure) doc.failure = { ...failure, message: failure.message.slice(0, 300) }
      if (conflict) doc.conflict = jsonCopy(conflict)
      return record
    })
  }

  /** The host asks the user before choosing. A conflict never silently rebases. */
  resolveConflicts(choice: 'local' | 'remote'): Promise<JournalRecord> {
    return this.change(record => {
      if (!record) throw new Error('Widget data has not finished loading.')
      let changed = false
      for (const doc of Object.values(record.documents)) {
        if (!doc.conflict) continue
        changed = true
        doc.remote = jsonCopy(doc.conflict)
        if (choice === 'remote') {
          doc.value = jsonCopy(doc.conflict.value)
          doc.deleted = doc.conflict.deleted
          doc.pending = []
        } else {
          doc.pending = [{ id: this.operationId(), value: jsonCopy(doc.value), deleted: doc.deleted, expectedRevision: doc.conflict.revision, attempted: false }]
          if (doc.conflict.revision === null && doc.conflict.observedAt) doc.pending[0]!.expectedAbsentAt = doc.conflict.observedAt
        }
        delete doc.conflict
        delete doc.lease
        delete doc.failure
      }
      return changed ? record : null
    })
  }

  retryFailures(includeFatal = false): Promise<JournalRecord> {
    return this.change(record => {
      if (!record) throw new Error('Widget data has not finished loading.')
      let changed = false
      for (const doc of Object.values(record.documents)) {
        if (doc.failure && (includeFatal || doc.failure.kind !== 'fatal')) {
          delete doc.failure
          changed = true
        }
      }
      return changed ? record : null
    })
  }

  async checkpoint(): Promise<DurableCheckpoint> {
    const record = await this.read()
    if (!record) throw new Error('Widget data has not finished loading.')
    return { durable: true, ...persistenceSnapshot(record) }
  }
}
