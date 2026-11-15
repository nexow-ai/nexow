import { createWidgetRecord, newId, putWidgetDataItem, setWidgetState } from '~/widgets/db'
import { stateOf, type DataSessionInfo } from './contracts'

/** Only the conflict path creates a copy. Fresh IDs ensure that a retry cannot
 * replace a backup the owner has already edited on another device. */
export async function saveDataConflictBackup(snapshot: DataSessionInfo, assertAccount: () => void): Promise<string> {
  const widgetId = newId(), versionId = newId()
  assertAccount()
  await createWidgetRecord(widgetId, [{ id: versionId, prompt: '', ...snapshot.source, createdAt: Date.now() }], versionId)
  assertAccount()
  await setWidgetState(widgetId, stateOf(snapshot.items))
  assertAccount()
  for (const item of snapshot.items.filter(row => row.kind === 'store' && !row.deleted)) {
    await putWidgetDataItem({ widgetId, key: item.key, value: item.value, updatedAt: Date.parse(item.updated_at) })
    assertAccount()
  }
  return widgetId
}
