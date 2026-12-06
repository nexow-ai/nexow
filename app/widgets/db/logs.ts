// Per-version console logs, and the recycle snapshot that captures a widget's whole
// removable state so a delete can be undone.

import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import { MAX_LOGS as _MAX_LOGS } from './prune'
import { beginWidgetDataOperation } from './operationScope'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'
import type { WidgetLogEntry, WidgetRecord } from './types'
import { ATTACHMENT_STORE, LINK_STORE, LOG_STORE, STATE_STORE, STORE, WIDGET_DATA_STORE, db } from './connection'
import { wiresChangedUnderneath } from './records'
import { getWidgetState, listWidgetData, widgetDataRowId, type WidgetDataItem } from './state'

export interface LogRecord {
  versionId: string
  entries: WidgetLogEntry[]
}

// ---------------------------------------------------------------------------
// Recycle snapshot — capture a widget's full removable state (code/version record
// + runtime state + the links touching it) BEFORE deleteWidgetRecord hard-deletes
// it, so an undo of the deletion can restore everything, not just the layout box
// (SCALABILITY_FINDINGS #39). In-memory, session-scoped (held by useDashboards).
// ---------------------------------------------------------------------------

export interface RecycledWidget {
  record: WidgetRecord
  state: Record<string, unknown>
  links: unknown[]
  attachments: unknown[]
  /** Optional for snapshots from before durable items were included. */
  data?: WidgetDataItem[]
  dataSession?: WidgetDataArchiveBinding
}

/** Snapshot code, runtime state, durable items, links and attachments. */
export async function snapshotWidgetForRecycle(widgetId: string, dataSession?: WidgetDataArchiveBinding): Promise<RecycledWidget | null> {
  if (isCloudMode()) return cloud.snapshotWidgetForRecycle(widgetId, dataSession)
  if (dataSession) throw new Error('Shared widget archives require the original cloud account.')
  const operation = beginWidgetDataOperation()
  try {
    const database = await db()
    operation.assert()
    const record = (await database.get(STORE, widgetId)) as WidgetRecord | undefined
    operation.assert()
    if (!record) return null
    const linkStore = database.transaction(LINK_STORE).objectStore(LINK_STORE)
    const ids = new Set<IDBValidKey>([
      ...(await linkStore.index('sourceWidgetId').getAllKeys(widgetId)),
      ...(await linkStore.index('targetWidgetId').getAllKeys(widgetId))
    ])
    operation.assert()
    const links = (await Promise.all([...ids].map((id) => database.get(LINK_STORE, id)))).filter(Boolean)
    operation.assert()
    const attachmentStore = database.transaction(ATTACHMENT_STORE).objectStore(ATTACHMENT_STORE)
    const attachmentIds = await attachmentStore.index('widgetId').getAllKeys(widgetId)
    operation.assert()
    const attachments = (
      await Promise.all(attachmentIds.map((id) => database.get(ATTACHMENT_STORE, id)))
    ).filter(Boolean)
    operation.assert()
    const state = await getWidgetState(widgetId)
    operation.assert()
    const data = await listWidgetData(widgetId)
    operation.assert()
    return { record, state, links, attachments, data }
  } finally { operation.dispose() }
}

/** Restore a recycled widget including durable authored items in one transaction. */
export async function restoreWidgetFromRecycle(snap: RecycledWidget): Promise<void> {
  const operation = beginWidgetDataOperation()
  try {
    if (isCloudMode()) await cloud.restoreWidgetFromRecycle(snap)
    else {
      const database = await db()
      operation.assert()
      const tx = database.transaction([STORE, STATE_STORE, WIDGET_DATA_STORE, LINK_STORE, ATTACHMENT_STORE], 'readwrite')
      try {
        await tx.objectStore(STORE).put(snap.record)
        operation.assert()
        if (snap.dataSession) throw new Error('Shared widget archives require the original cloud account.')
        await tx.objectStore(STATE_STORE).put({ widgetId: snap.record.widgetId, state: snap.state })
        operation.assert()
        for (const item of snap.data ?? []) {
          const widgetId = snap.record.widgetId
          await tx.objectStore(WIDGET_DATA_STORE).put({ ...item, widgetId, id: widgetDataRowId(widgetId, item.key) })
          operation.assert()
        }
        for (const l of snap.links) {
          await tx.objectStore(LINK_STORE).put(l)
          operation.assert()
        }
        for (const a of snap.attachments ?? []) {
          await tx.objectStore(ATTACHMENT_STORE).put(a)
          operation.assert()
        }
        await tx.done
      } catch (error) {
        try { tx.abort() } catch { /* A failed transaction may already be closed. */ }
        await tx.done.catch(() => {})
        throw error
      }
    }
    operation.assert()
    if (snap.links.length) wiresChangedUnderneath()
  } finally { operation.dispose() }
}

/**
 * Persisted logs for a single version (oldest first), or [] if none. Pass `limit`
 * to load only the most recent N entries (e.g. on widget load, to avoid hydrating
 * a huge backlog).
 *
 * DEVICE-LOCAL IN BOTH MODES. Logs are per-device observability, not account content, so
 * they are deliberately never replicated. But the cloud driver backed them with a plain
 * in-process Map, which meant that in cloud mode — the signed-in DEFAULT — the whole log
 * trail vanished on every reload, directly contradicting this module's own promise of
 * persistence. A runtime error a user wants to paste into the chat was gone the moment they
 * refreshed. So the log functions do NOT dispatch on storage mode: they always use
 * IndexedDB, which gives durability without adding replication churn.
 */
export async function getVersionLogs(versionId: string, limit?: number): Promise<WidgetLogEntry[]> {
  const rec: LogRecord | undefined = await (await db()).get(LOG_STORE, versionId)
  const entries = rec?.entries ?? []
  return limit && entries.length > limit ? entries.slice(entries.length - limit) : entries
}

/** Replace a version's persisted logs, keeping only the most recent MAX_LOGS. */
export async function saveVersionLogs(versionId: string, entries: WidgetLogEntry[]): Promise<void> {
  // Device-local in both modes — see getVersionLogs.
  const trimmed = entries.length > _MAX_LOGS ? entries.slice(entries.length - _MAX_LOGS) : entries
  const persisted = trimmed.map((entry) => ({
    level: entry.level,
    message: entry.message,
    time: entry.time
  }))
  await (await db()).put(LOG_STORE, { versionId, entries: persisted })
}

/** Forget a version's logs (used by the Logs tab's clear button). */
export async function clearVersionLogs(versionId: string): Promise<void> {
  // Device-local in both modes — see getVersionLogs.
  await (await db()).delete(LOG_STORE, versionId)
}
