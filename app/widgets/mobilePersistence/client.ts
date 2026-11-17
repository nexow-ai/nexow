import type { WidgetDataItem } from '~/widgets/db'
import type { MobileWidgetConflictData, MobileWidgetMutationAck, MobileWidgetPersistenceSnapshot } from '../mobilePersistenceContract'
import { WidgetJournal, jsonCopy, persistenceSnapshot, validateJournalRecord, type DurableCheckpoint, type JournalRecord, type JournalSeed, type JournalStorage, type PersistenceSnapshot } from './journal'
import { indexedDbJournalStorage } from './indexedDb'
import { hasNativePersistence, nativeJournalStorage, requestNativePersistence } from './native'

export interface MobilePersistenceSeed extends MobileWidgetPersistenceSnapshot { ownerId: string }
export interface MobilePersistencePayload extends MobileWidgetPersistenceSnapshot {
  state: Record<string, unknown>
  storeItems: WidgetDataItem[]
}
export function journalSeed(payload: MobilePersistencePayload): JournalSeed {
  if (payload.persistenceLoaded !== true || !payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)
    || !(payload.stateRevision === null || typeof payload.stateRevision === 'string')
    || !payload.storeRevisions || !Array.isArray(payload.storeItems)) throw new Error('Widget data has not finished loading.')
  const documents: JournalSeed['documents'] = { state: { value: jsonCopy(payload.state), deleted: false, revision: payload.stateRevision } }
  const items = new Map(payload.storeItems.map(item => [item.key, item]))
  for (const [key, revision] of Object.entries(payload.storeRevisions)) {
    if (typeof revision !== 'string') throw new Error('A widget data revision is missing.')
    const item = items.get(key)
    documents['store:' + key] = { value: item ? jsonCopy(item.value) : null, deleted: !item, revision }
  }
  for (const key of items.keys()) if (!Object.hasOwn(payload.storeRevisions, key)) throw new Error('A widget data revision is missing.')
  return { documents, ...(payload.readAt ? { readAt: payload.readAt } : {}) }
}
export interface MobilePersistenceClientOptions {
  ownerId: string
  widgetId: string
  token: () => string | null
  assertCurrent: () => void
  writeGate?: () => Promise<void> | null
  onChange?: (snapshot: PersistenceSnapshot) => void
  storage?: JournalStorage
  native?: boolean
  request?: (path: string, options: { method: 'POST' | 'PUT'; headers: Record<string, string>; body: Record<string, unknown> }) => Promise<MobileWidgetMutationAck>
}

/** A private widget's canonical data. Native owns the queue/pump when available;
 * browser-installed widgets use the identical journal protocol in IndexedDB. */
export class MobilePersistenceClient {
  readonly journal: WidgetJournal
  readonly native: boolean
  private syncing: Promise<void> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private lastToken: string | null = null
  private status: PersistenceSnapshot = { status: 'saving', message: 'Loading saved widget data…' }
  private lease = crypto.randomUUID()
  constructor(private opts: MobilePersistenceClientOptions) {
    this.native = opts.native ?? hasNativePersistence()
    this.journal = new WidgetJournal(opts.storage ?? (this.native ? nativeJournalStorage : indexedDbJournalStorage), opts.ownerId, opts.widgetId)
  }
  snapshot(): PersistenceSnapshot { return this.status }
  private changed(record: JournalRecord): JournalRecord {
    validateJournalRecord(record, this.opts.ownerId, this.opts.widgetId)
    this.status = persistenceSnapshot(record)
    this.opts.onChange?.(this.status)
    return record
  }
  async prepare(payload?: MobilePersistencePayload): Promise<JournalRecord> {
    this.opts.assertCurrent()
    const record = payload ? await this.journal.seed(journalSeed(payload)) : await this.journal.read()
    this.opts.assertCurrent()
    if (!record) throw new Error('Saved widget data is unavailable. Reconnect to load it before making changes.')
    this.changed(record)
    this.wake()
    return record
  }
  async read(): Promise<JournalRecord> {
    this.opts.assertCurrent()
    const record = await this.journal.read()
    this.opts.assertCurrent()
    if (!record) throw new Error('Widget data has not finished loading.')
    return this.changed(record)
  }
  async stageState(patch: Record<string, unknown>, removed: readonly string[] = []): Promise<void> {
    this.opts.assertCurrent()
    const copy = jsonCopy(patch)
    const record = await this.journal.stage('state', value => {
      const next: Record<string, unknown> = { ...(value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}), ...copy }
      for (const key of removed) delete next[key]
      return next
    })
    this.opts.assertCurrent()
    this.changed(record)
    this.wake()
  }
  async store(method: string, key: string, value?: unknown): Promise<unknown> {
    this.opts.assertCurrent()
    if (method === 'get' || method === 'list') {
      const record = await this.read()
      if (method === 'get') {
        const doc = record.documents['store:' + key]
        return !doc || doc.deleted ? null : jsonCopy(doc.value)
      }
      return Object.entries(record.documents).filter(([id, doc]) => id.startsWith('store:') && !doc.deleted)
        .map(([id, doc]) => ({ key: id.slice(6), value: jsonCopy(doc.value), updatedAt: doc.updatedAt }))
    }
    if (method !== 'put' && method !== 'delete') throw new Error('Unknown widget store operation.')
    if (!key || key.length > 200) throw new Error('ctx.store: a key (string, ≤200 chars) is required')
    const copy = method === 'delete' ? null : jsonCopy(value)
    const record = await this.journal.stage('store:' + key, () => copy, method === 'delete', { retryRejected: true })
    this.opts.assertCurrent()
    this.changed(record)
    this.wake()
    return true
  }
  async checkpoint(): Promise<DurableCheckpoint> {
    const record = await this.read()
    return { durable: true, ...persistenceSnapshot(record) }
  }
  async resolve(choice: 'local' | 'remote'): Promise<void> {
    this.opts.assertCurrent()
    this.changed(await this.journal.resolveConflicts(choice))
    this.opts.assertCurrent()
    this.wake()
  }
  async retry(): Promise<void> {
    this.opts.assertCurrent()
    this.changed(await this.journal.retryFailures(true))
    await this.sync()
  }
  wake(): void {
    if (this.disposed) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.sync().catch(() => {})
    }, 300)
  }
  async flushCloud(): Promise<void> {
    await this.sync()
    const record = await this.read()
    if (Object.values(record.documents).some(doc => doc.pending.length)) throw new Error(persistenceSnapshot(record).message ?? 'Widget changes are saved on this device and have not synced yet.')
  }
  async sync(): Promise<void> {
    if (this.disposed) return
    if (this.syncing) return this.syncing
    this.syncing = this.runSync().finally(() => { this.syncing = null })
    return this.syncing
  }
  private async runSync(): Promise<void> {
    this.opts.assertCurrent()
    if (this.native) {
      const record = await requestNativePersistence<JournalRecord>('sync', { ownerId: this.opts.ownerId, widgetId: this.opts.widgetId })
      this.opts.assertCurrent()
      this.changed(record)
      return
    }
    const token = this.opts.token()
    if (!token || token === 'offline') return
    if (token !== this.lastToken) { this.lastToken = token; await this.journal.retryFailures() }
    await this.opts.writeGate?.()
    this.opts.assertCurrent()
    let pending = true
    let networkFailed = false
    while (pending && !this.disposed && !networkFailed) {
      pending = false
      const record = await this.read()
      for (const [id, doc] of Object.entries(record.documents)) {
        if (!doc.pending.length || doc.conflict) continue
        const op = await this.journal.claim(id, this.lease)
        if (!op) continue
        pending = true
        try {
          this.opts.assertCurrent()
          const currentToken = this.opts.token()
          if (!currentToken || currentToken === 'offline') throw new Error('The mobile widget session expired.')
          const state = id === 'state'
          const body = { operationId: op.id, expectedRevision: op.expectedRevision,
            ...(op.expectedRevision === null && op.expectedAbsentAt ? { expectedAbsentAt: op.expectedAbsentAt } : {}),
            ...(state ? { state: op.value } : { method: op.deleted ? 'delete' : 'put', key: id.slice(6), value: op.value }) }
          const request = this.opts.request ?? ((path, options) => $fetch<MobileWidgetMutationAck>(path, options))
          const ack = await request(`/api/mobile/widgets/${encodeURIComponent(this.opts.widgetId)}/${state ? 'state' : 'store'}`, {
            method: state ? 'PUT' : 'POST', headers: { authorization: `Bearer ${currentToken}` }, body
          })
          this.opts.assertCurrent()
          if (ack.operationId !== op.id) throw new Error('The widget save acknowledgment did not match its operation.')
          this.changed(await this.journal.acknowledge(id, op.id, ack.revision))
        } catch (error) {
          this.opts.assertCurrent()
          const fault = error as { statusCode?: number; status?: number; data?: { data?: MobileWidgetConflictData } & Partial<MobileWidgetConflictData> }
          const code = Number(fault.statusCode ?? fault.status ?? 0)
          const conflict = fault.data?.data ?? fault.data
          if (code === 409 && conflict?.code === 'widget_data_conflict' && conflict.operationId === op.id && conflict.document) {
            this.changed(await this.journal.fail(id, op.id, undefined, conflict.document))
          } else {
            const kind = code === 401 || code === 403 ? 'auth' : code >= 400 && code < 500 ? 'fatal' : 'network'
            this.changed(await this.journal.fail(id, op.id, {
              kind, message: kind === 'network' ? 'Saved on this device. Waiting to sync.' : kind === 'auth' ? 'Sign in again to sync the changes saved on this device.' : 'The server could not accept these changes. Your data is saved on this device.'
            }))
            networkFailed = true
          }
        }
      }
    }
    const remaining = await this.read()
    if (!this.disposed && Object.values(remaining.documents).some(doc => doc.pending.length && !doc.conflict && doc.failure?.kind !== 'auth' && doc.failure?.kind !== 'fatal')) {
      this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.sync().catch(() => {}) }, 15_000)
    }
  }
  dispose(): void {
    this.disposed = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }
}
