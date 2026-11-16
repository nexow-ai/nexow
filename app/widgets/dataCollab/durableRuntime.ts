import type { DataItem, DataSessionInfo, DataUpdate } from './contracts'
import { dataRpc, itemId } from './contracts'
import { versionFiles, type WidgetFile } from '~/widgets/files'
import { isDataSourcePath } from './source'
import { hasNativePersistence, requestNativePersistence } from '~/widgets/mobilePersistence/native'
import type { DurableCheckpoint, PersistenceSnapshot } from '~/widgets/mobilePersistence/journal'
import { equivalentSharedAck, SharedWidgetJournal, sharedPersistenceStatus, type SharedJournalRecord, type SharedJournalStorage } from './durableJournal'
import { sharedJournalStorage } from './durableStorage'

export interface DurableSharedOptions {
  ownerId: string
  sessionId: string
  client: unknown
  files: () => readonly WidgetFile[]
  valid: () => boolean
  snapshot?: () => DataSessionInfo | null
  storage?: SharedJournalStorage
  native?: boolean
  fault: (error: Error) => void
  status?: (value: PersistenceSnapshot) => void
}
function fileIdentity(files: readonly WidgetFile[]): string {
  return JSON.stringify(files.filter(file => isDataSourcePath(file.path)).map(file => [file.path, file.code]).sort(([a], [b]) => a!.localeCompare(b!)))
}
export const sharedSourceIdentity = (info: DataSessionInfo) => fileIdentity(versionFiles(info.source))
function sameSource(record: SharedJournalRecord, info: DataSessionInfo): boolean {
  return record.sessionId === info.id && record.sourceWidgetId === info.widgetId && sharedSourceIdentity(record.snapshot) === sharedSourceIdentity(info)
}
function errorKind(error: unknown): 'network' | 'auth' | 'fatal' {
  const value = error as { message?: string; code?: string; statusCode?: number }
  if (value.code === '42501' || value.statusCode === 401 || value.statusCode === 403 || /access_revoked|not_authorized/.test(value.message ?? '')) return 'auth'
  if (/code_changed|source_changed|saved shared|cannot be read|acknowledgement/.test(value.message ?? '')) return 'fatal'
  return 'network'
}

/** Local acceptance and cloud acceptance are deliberately separate. The SDK
 *  receives success only after the original atomic batch is durably journaled. */
export class DurableSharedRuntime {
  readonly journal: SharedWidgetJournal
  private ready: Promise<void> | null = null
  private syncing: Promise<void> | null = null
  private resync = false
  private active = true
  private currentStatus: PersistenceSnapshot = { status: 'pending', message: 'Loading shared data.' }
  private readonly native: boolean
  constructor(private opts: DurableSharedOptions) {
    this.journal = new SharedWidgetJournal(opts.storage ?? sharedJournalStorage(), opts.ownerId, opts.sessionId)
    this.native = opts.native ?? hasNativePersistence()
  }
  private ensure() { if (!this.active || !this.opts.valid()) throw new Error('access_revoked') }
  private publish(record: SharedJournalRecord) { this.currentStatus = sharedPersistenceStatus(record); this.opts.status?.(this.currentStatus) }
  status(): PersistenceSnapshot { return { ...this.currentStatus } }
  private checkSource(info: DataSessionInfo, record?: SharedJournalRecord | null) {
    if (info.id !== this.opts.sessionId || fileIdentity(this.opts.files()) !== sharedSourceIdentity(info) || (record && !sameSource(record, info))) throw new Error('code_changed: shared source requires a fresh authorized frame')
  }
  private async remoteInfo(): Promise<DataSessionInfo> {
    this.ensure()
    const info = await dataRpc<DataSessionInfo>(this.opts.client, 'widget_data_info', { p_session: this.opts.sessionId })
    this.ensure()
    return info
  }
  private initialize(): Promise<void> {
    this.ensure()
    this.ready ??= (async () => {
      let record = await this.journal.read()
      this.ensure()
      if (record) this.checkSource(record.snapshot)
      else {
        // Only native's authenticated payload may supply this cache seed. The
        // native port independently verifies the frame/session association.
        const snapshot = (this.native ? this.opts.snapshot?.() : null) ?? await this.remoteInfo()
        this.ensure(); this.checkSource(snapshot)
        record = await this.journal.seed(snapshot)
      }
      this.ensure(); this.publish(record)
    })()
    return this.ready
  }
  async info(): Promise<DataSessionInfo> {
    await this.initialize()
    const record = await this.journal.read()
    this.ensure()
    if (!record) throw new Error('Shared data has not finished loading.')
    this.publish(record)
    // Previously authorized local data is usable offline. Revalidation happens
    // before every cloud write and never converts a shared frame to private.
    void this.sync().catch(() => {})
    return { ...record.snapshot, items: record.items }
  }
  async commit(updates: DataUpdate[]): Promise<DataItem[]> {
    await this.initialize(); this.ensure()
    const record = await this.journal.stage(updates)
    this.ensure(); this.publish(record)
    if (record.conflict) this.opts.fault(Object.assign(new Error('data_conflict'), { code: '40001' }))
    void this.sync().catch(() => {})
    const wanted = new Set(updates.map(itemId))
    return record.items.filter(item => wanted.has(itemId(item)))
  }
  async checkpoint(): Promise<DurableCheckpoint> {
    await this.initialize(); this.ensure()
    const checkpoint = await this.journal.checkpoint()
    this.ensure()
    this.currentStatus = checkpoint; this.opts.status?.(checkpoint)
    return checkpoint
  }
  async drain(): Promise<void> {
    await this.initialize(); this.ensure()
    const record = await this.journal.read()
    if (record?.failure?.kind === 'auth') {
      const info = await this.remoteInfo()
      this.checkSource(info, record)
      this.publish(await this.journal.reauthorize(info))
    }
    await this.sync()
    const checkpoint = await this.checkpoint()
    if (checkpoint.status !== 'saved') throw new Error(checkpoint.message ?? 'Shared data is still waiting to sync.')
  }
  async resolvePersistence(choice: 'local' | 'remote'): Promise<DurableCheckpoint> {
    await this.initialize(); this.ensure()
    await this.syncing?.catch(() => {})
    this.ensure()
    const record = await this.journal.read()
    const info = await this.remoteInfo()
    this.checkSource(info, record)
    this.publish(await this.journal.resolve(choice, info))
    this.ensure()
    void this.sync().catch(() => {})
    return this.checkpoint()
  }
  async retryPersistence(authorized?: DataSessionInfo): Promise<void> {
    await this.initialize(); this.ensure()
    await this.syncing?.catch(() => {})
    const record = await this.journal.read()
    const info = authorized ?? await this.remoteInfo()
    this.ensure(); this.checkSource(info, record)
    this.publish(await this.journal.reauthorize(info))
    await this.drain()
  }
  dispose() { this.active = false }
  async settled(): Promise<void> { await Promise.allSettled([this.ready, this.syncing]) }
  sync(): Promise<void> {
    if (this.syncing) { this.resync = true; return this.syncing }
    this.syncing = (async () => {
      do { this.resync = false; await this.pump() }
      while (this.resync && this.active && this.opts.valid())
    })().finally(() => { this.syncing = null })
    return this.syncing
  }
  private async pump(): Promise<void> {
    await this.initialize(); this.ensure()
    let record = await this.journal.read()
    if (!record) return
    this.publish(record)
    if (record.conflict) { this.opts.fault(Object.assign(new Error('data_conflict'), { code: '40001' })); return }
    if (record.failure && record.failure.kind !== 'network') return
    if (this.native) {
      if (record.pending.length) {
        await requestNativePersistence('sync', { ownerId: this.opts.ownerId, widgetId: this.journal.widgetId })
        this.ensure()
        record = await this.journal.read()
        if (record) {
          this.publish(record)
          if (record.failure && record.failure.kind !== 'network') this.opts.fault(new Error(`${record.failure.kind === 'auth' ? 'access_revoked' : 'code_changed'}: ${record.failure.message}`))
        }
      }
      return
    }
    if (!record.pending.length) {
      try {
        const info = await this.remoteInfo()
        this.checkSource(info, record)
        record = await this.journal.seed(info)
        this.ensure(); this.publish(record)
      } catch (error) { if (errorKind(error) !== 'network') this.opts.fault(error instanceof Error ? error : new Error('access_revoked')) }
      return
    }
    const lease = crypto.randomUUID()
    for (;;) {
      this.ensure()
      const batch = await this.journal.claim(lease)
      this.ensure()
      if (!batch) return
      try {
        record = (await this.journal.read())!
        const info = await this.remoteInfo()
        this.checkSource(info, record)
        const equivalent = equivalentSharedAck(batch.updates, info.items, this.opts.ownerId)
        if (equivalent) {
          this.publish(await this.journal.acknowledge(batch.id, equivalent))
          continue
        }
        const byId = new Map(info.items.map(item => [itemId(item), item]))
        if (batch.updates.some(update => (byId.get(itemId(update))?.rev ?? 0) !== update.expectedRev)) {
          this.publish(await this.journal.fail(batch.id, undefined, info.items))
          this.opts.fault(Object.assign(new Error('data_conflict'), { code: '40001' }))
          return
        }
        const rows = await dataRpc<DataItem[]>(this.opts.client, 'widget_data_write', { p_session: this.opts.sessionId, p_updates: batch.updates })
        this.ensure()
        this.publish(await this.journal.acknowledge(batch.id, rows))
      } catch (error) {
        if (!this.active || !this.opts.valid()) return
        const failure = error as { message?: string; code?: string }
        if (failure.code === '40001' || failure.message?.includes('data_conflict')) {
          try {
            const info = await this.remoteInfo()
            this.checkSource(info, record)
            const equivalent = equivalentSharedAck(batch.updates, info.items, this.opts.ownerId)
            if (equivalent) { this.publish(await this.journal.acknowledge(batch.id, equivalent)); continue }
            this.publish(await this.journal.fail(batch.id, undefined, info.items))
          } catch (readError) {
            this.publish(await this.journal.fail(batch.id, { kind: errorKind(readError), message: readError instanceof Error ? readError.message : 'Shared data unavailable' }))
          }
        } else this.publish(await this.journal.fail(batch.id, { kind: errorKind(error), message: error instanceof Error ? error.message : 'Shared data unavailable' }))
        this.opts.fault(error instanceof Error ? error : new Error('Shared data unavailable'))
        return
      }
    }
  }
}
