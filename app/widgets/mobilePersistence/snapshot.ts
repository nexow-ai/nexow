import type { WidgetRuntimeData } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import { uid } from '~/sync/session'
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { assertWidgetUsesPrivateData } from '~/widgets/dataCollab/archiveBinding'

/** The journal is canonical for private cloud widgets even before realtime has
 * projected a successful save into the workspace cache. Read it after draining
 * live frames, and keep using it if the frame has already unregistered. */
export async function readWidgetRuntimeSnapshot(widgetId: string): Promise<WidgetRuntimeData | null> {
  if (!isCloudMode() || !widgetId) return null
  const ownerId = uid()
  if (!ownerId) return null
  const operation = beginWidgetDataOperation()
  try {
    await assertWidgetUsesPrivateData(widgetId)
    operation.assert()
    const [{ indexedDbJournalStorage }, { hasNativePersistence, nativeJournalStorage }, { jsonCopy, validateJournalRecord }] = await Promise.all([
      import('./indexedDb'), import('./native'), import('./journal')
    ])
    operation.assert()
    const storage = hasNativePersistence() ? nativeJournalStorage : indexedDbJournalStorage
    const stored = await storage.read(ownerId, widgetId)
    operation.assert()
    if (!stored) return null
    const record = validateJournalRecord(stored, ownerId, widgetId)
    const state = record.documents.state!
    if (!state.deleted && (!state.value || typeof state.value !== 'object' || Array.isArray(state.value))) {
      throw new Error('The saved widget state cannot be archived safely. It has been kept for recovery.')
    }
    return jsonCopy({
      state: state.deleted ? {} : state.value,
      items: Object.entries(record.documents)
        .filter(([id, document]) => id.startsWith('store:') && !document.deleted)
        .map(([id, document]) => ({ key: id.slice(6), value: document.value, updatedAt: document.updatedAt }))
    }) as WidgetRuntimeData
  } finally { operation.dispose() }
}
