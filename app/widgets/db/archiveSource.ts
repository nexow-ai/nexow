import { getWidgetRecord, getWidgetState, listWidgetData } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import { liveUid, syncClient, uid } from '~/sync/session'
import { beginWidgetDataOperation } from './operationScope'
import type { ScreenResumeSource } from '~/widgets/db'
import type { WidgetFile } from '~/widgets/files'
import { captureWidgetDataArchiveBinding, validateWidgetDataArchiveRestore } from '~/widgets/dataCollab/archiveBinding'
import { drainWidgetData } from '~/widgets/dataCollab/persistence'
import { readWidgetRuntimeSnapshot } from '~/widgets/mobilePersistence/snapshot'

/** A missing cache entry does not prove the source was deleted. Only an
 * authoritative owner-scoped read permits recovery as an independent copy. */
export async function hasOwnedArchiveSource(widgetId: string): Promise<boolean> {
  const operation = beginWidgetDataOperation()
  try {
    if (!isCloudMode()) {
      const record = await getWidgetRecord(widgetId)
      operation.assert()
      return !!record
    }
    const ownerId = uid(), client = syncClient()
    const assert = () => {
      operation.assert()
      if (!ownerId || syncClient() !== client) throw new Error('The widget account changed. Reopen its archive in the current account.')
    }
    if (!client || await liveUid() !== ownerId) throw new Error('Sign in to verify the original widget before restoring its archive.')
    assert()
    const { data, error } = await client.from('user_docs').select('data, deleted')
      .eq('user_id', ownerId!).eq('collection', 'widget').eq('doc_id', widgetId).maybeSingle()
    assert()
    if (error) throw new Error('The original widget could not be checked. Its archive has been kept; please retry.')
    if (!data || data.deleted) return false
    if (!data.data || typeof data.data !== 'object' || Array.isArray(data.data)) throw new Error('The original widget record could not be read safely. Its archive has been kept.')
    return true
  } finally { operation.dispose() }
}

/** Widget, screen and group close archives share one source-resume contract.
 * Null permits an independent private recovery copy; shared failures throw. */
export async function resolveOwnedArchiveSource(source: Pick<ScreenResumeSource, 'sourceWidgetId' | 'dataSession'>, files?: readonly WidgetFile[]): Promise<{ widgetId: string; shared: boolean } | null> {
  const operation = beginWidgetDataOperation()
  try {
    if (source.dataSession) {
      const result = await validateWidgetDataArchiveRestore(source.dataSession, files)
      operation.assert()
      return { ...result, shared: true }
    }
    const association = await captureWidgetDataArchiveBinding(source.sourceWidgetId)
    operation.assert()
    if (association) {
      const result = await validateWidgetDataArchiveRestore(association)
      operation.assert()
      return { ...result, shared: true }
    }
    const exists = await hasOwnedArchiveSource(source.sourceWidgetId)
    operation.assert()
    return exists ? { widgetId: source.sourceWidgetId, shared: false } : null
  } finally { operation.dispose() }
}

/** Private metadata for a close backup; public code payloads never include it. */
export async function captureOwnedArchiveSource(widgetId: string, ref = widgetId, files?: readonly WidgetFile[]): Promise<ScreenResumeSource> {
  const operation = beginWidgetDataOperation()
  try {
    await drainWidgetData(widgetId)
    operation.assert()
    const dataSession = await captureWidgetDataArchiveBinding(widgetId, files)
    operation.assert()
    if (dataSession) return { ref, sourceWidgetId: widgetId, dataSession }
    let runtimeData = await readWidgetRuntimeSnapshot(widgetId)
    operation.assert()
    if (!runtimeData) {
      const [state, items] = await Promise.all([getWidgetState(widgetId), listWidgetData(widgetId)])
      operation.assert()
      runtimeData = { state, items: items.map(({ key, value, updatedAt }) => ({ key, value, updatedAt })) }
    }
    return { ref, sourceWidgetId: widgetId, runtimeData: JSON.parse(JSON.stringify(runtimeData)) }
  } finally { operation.dispose() }
}
