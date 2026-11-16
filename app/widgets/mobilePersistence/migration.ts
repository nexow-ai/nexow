import { effectScope, watch } from 'vue'
import { storageMode, setStorageMode, type StorageMode } from '~/sync/mode'
import { syncClient, uid } from '~/sync/session'
import { drainAllWidgetData, freezeWidgetDataAcceptance } from '~/widgets/dataCollab/persistence'
import { dataRpc, type DataSession } from '~/widgets/dataCollab/contracts'
import { MobilePersistenceClient, type MobilePersistenceClientOptions } from './client'
import { beginOwnerJournalMigration, listOwnerJournals } from './indexedDb'
import { persistenceSnapshot, type JournalRecord } from './journal'
import { hasNativePersistence } from './capability'

export interface WidgetPersistenceMove {
  assertCurrent(): void
  assertSealed(): Promise<void>
  setMode(mode: StorageMode): void
  release(): Promise<void>
}

function assertSettled(records: readonly JournalRecord[]) {
  for (const record of records) {
    const status = persistenceSnapshot(record)
    if (status.status !== 'saved') throw new Error(`Resolve the saved changes for widget ${record.widgetId} before changing storage. ${status.message ?? ''}`.trim())
  }
}

/** Quiesce accepted edits before a destructive storage move. Only this owner's
 * journals are locked; all values and foreign-owner records stay on disk. */
export async function beginWidgetPersistenceMove(options: { request?: MobilePersistenceClientOptions['request'] } = {}): Promise<WidgetPersistenceMove> {
  const ownerId = uid(), client = syncClient()
  if (!ownerId || !client) throw new Error('Sign in before changing widget storage.')
  if (hasNativePersistence()) throw new Error('Change widget storage from your Nexow workspace in a browser.')
  let expectedMode = storageMode(), invalidated = false, released = false, renewalError: unknown = null
  const observers = effectScope(true)
  observers.run(() => watch([() => uid(), () => storageMode()], () => {
    if (uid() !== ownerId || storageMode() !== expectedMode) invalidated = true
  }, { flush: 'sync' }))
  const assertCurrent = () => {
    if (released || invalidated || uid() !== ownerId || syncClient() !== client || storageMode() !== expectedMode) throw new Error('The widget account or storage mode changed. Nothing else was moved.')
    if (renewalError) throw new Error('The widget storage move protection expired. Nothing else was moved; retry.')
    acceptance.assertHeld()
  }
  let acceptance: ReturnType<typeof freezeWidgetDataAcceptance>
  try { acceptance = freezeWidgetDataAcceptance(ownerId) }
  catch (error) { observers.stop(); throw error }
  let lease: Awaited<ReturnType<typeof beginOwnerJournalMigration>> | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  const release = async () => {
    if (released) return
    released = true
    if (timer) clearInterval(timer)
    observers.stop()
    try { await lease?.release() }
    finally { acceptance.release() }
  }
  try {
    const { data, error } = await client.auth.getSession()
    assertCurrent()
    if (error || !data.session || data.session.user.id !== ownerId || !data.session.access_token) throw new Error('Sign in to the current account before changing widget storage.')
    const token = data.session.access_token
    const shared = await dataRpc<DataSession[]>(client, 'widget_data_sessions_list')
    assertCurrent()
    if (!Array.isArray(shared)) throw new Error('Shared widget associations could not be checked. Nothing was moved.')
    if (shared.length) throw new Error('End or leave shared widget data sessions before changing storage. Their shared data has not been copied or removed.')
    await drainAllWidgetData()
    assertCurrent()
    lease = await beginOwnerJournalMigration(ownerId)
    assertCurrent()
    acceptance.publish()
    timer = setInterval(() => {
      try {
        assertCurrent()
        acceptance.renew()
        void lease!.renew().catch(error => { renewalError = error })
      } catch (error) { renewalError = error }
    }, 30_000)
    const records = await listOwnerJournals(ownerId)
    assertCurrent()
    if (expectedMode === 'cloud') {
      for (const record of records) {
        if (!Object.values(record.documents).some(document => document.pending.length)) continue
        const runtime = new MobilePersistenceClient({ ownerId, widgetId: record.widgetId, native: false,
          token: () => token, assertCurrent, storage: lease.storage, request: options.request })
        try {
          await runtime.prepare()
          await runtime.flushCloud()
        } finally { runtime.dispose() }
        assertCurrent()
      }
    }
    // Old cloud edits in a legacy local-mode account cannot silently replace
    // the newer local workspace when it returns to cloud. Keep both and refuse.
    const settled = await listOwnerJournals(ownerId)
    assertCurrent()
    assertSettled(settled)
    await lease.seal(settled)
    assertCurrent()
    return {
      assertCurrent,
      async assertSealed() { assertCurrent(); await lease!.assertSealed(); assertCurrent() },
      setMode(mode) { assertCurrent(); expectedMode = mode; setStorageMode(mode); assertCurrent() },
      release
    }
  } catch (error) {
    await release()
    throw error
  }
}
