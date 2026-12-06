// Backup export/import: a verbatim dump of every store.

import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { LibraryEntry, ScreenLibraryEntry, WidgetRecord, WidgetThumbnail, WorkspaceLibraryEntry } from './types'
import { ATTACHMENT_STORE, GROUP_LIBRARY_STORE, LIBRARY_STORE, LINK_STORE, LOG_STORE, NOTICE_STORE, SCREEN_LIBRARY_STORE, STATE_STORE, STORE, THUMBNAIL_STORE, USAGE_STORE, WIDGET_DATA_STORE, WORKSPACE_LIBRARY_STORE, db } from './connection'
import type { LogRecord } from './logs'
import { rowToItem, widgetDataRowId, type WidgetDataItem, type WidgetDataRow, type WidgetStateRecord } from './state'
import type { GroupLibraryEntry } from './savedLayouts'

// ---------------------------------------------------------------------------
// Backup export/import — a verbatim dump of every store, used by the
// export/import bundle (SCALABILITY_FINDINGS #27). Import is REPLACE semantics:
// the whole record graph is restored as-is, so widget/link/state ids stay
// consistent and cascade/link integrity is preserved without id remapping.
// ---------------------------------------------------------------------------

// STATS_STORE is deliberately absent: metrics are device telemetry, not content —
// a backup restored onto another machine should not carry this machine's CPU
// charts. Orphans a restore leaves behind age out via statsDb's 7-day sweep.
const ALL_STORES = [STORE, LOG_STORE, LIBRARY_STORE, LINK_STORE, STATE_STORE, WIDGET_DATA_STORE, GROUP_LIBRARY_STORE, USAGE_STORE, THUMBNAIL_STORE, SCREEN_LIBRARY_STORE, WORKSPACE_LIBRARY_STORE, NOTICE_STORE, ATTACHMENT_STORE] as const

export interface WidgetDbDump {
  widgets: WidgetRecord[]
  logs: LogRecord[]
  library: LibraryEntry[]
  links: unknown[]
  state: WidgetStateRecord[]
  /** ctx.store items. Optional so bundles exported before v10 import cleanly. */
  data?: WidgetDataItem[]
  groups: GroupLibraryEntry[]
  /** Token-usage events (typed in app/account/usageDb.ts; opaque here like links).
   *  Optional so bundles exported before v7 import cleanly. */
  usage?: unknown[]
  /** Rendered widget previews. Optional so bundles exported before v8 import cleanly. */
  thumbnails?: WidgetThumbnail[]
  /** Saved screens / workspaces. Optional so bundles exported before v9 import cleanly.
   *  Named for their stores, not for the live workspace tree — that lives in the
   *  localStorage blob (`local`), and these are saved COPIES of dashboard setups. */
  screenLibrary?: ScreenLibraryEntry[]
  workspaceLibrary?: WorkspaceLibraryEntry[]
  /** Platform notices (typed in app/account/noticeDb.ts; opaque here like links).
   *  Optional so bundles exported before v11 import cleanly. */
  notices?: unknown[]
  /** Widget attachments — declared Connection/Bot/Agent wiring (typed in
   *  ./attachmentDb; opaque here like links). Optional so bundles exported before
   *  v12 import cleanly. Without these a restore silently drops every "this widget
   *  listens to bot X" row while keeping the rebuilt code that depends on it. */
  attachments?: unknown[]
}

export async function exportWidgetDb(): Promise<WidgetDbDump> {
  if (isCloudMode()) return cloud.exportWidgetDb()
  const database = await db()
  const [widgets, logs, library, links, state, dataRows, groups, usage, thumbnails, screenLibrary, workspaceLibrary, notices, attachments] = await Promise.all([
    database.getAll(STORE),
    database.getAll(LOG_STORE),
    database.getAll(LIBRARY_STORE),
    database.getAll(LINK_STORE),
    database.getAll(STATE_STORE),
    database.getAll(WIDGET_DATA_STORE),
    database.getAll(GROUP_LIBRARY_STORE),
    database.getAll(USAGE_STORE),
    database.getAll(THUMBNAIL_STORE),
    database.getAll(SCREEN_LIBRARY_STORE),
    database.getAll(WORKSPACE_LIBRARY_STORE),
    database.getAll(NOTICE_STORE),
    database.getAll(ATTACHMENT_STORE)
  ])
  return { widgets, logs, library, links, state, data: (dataRows as WidgetDataRow[]).map(rowToItem), groups, usage, thumbnails, screenLibrary, workspaceLibrary, notices, attachments }
}

/** Replace every store with the dump's records, in one transaction. */
export async function importWidgetDb(dump: Partial<WidgetDbDump>): Promise<void> {
  if (isCloudMode()) return cloud.importWidgetDb(dump)
  const database = await db()
  const tx = database.transaction([...ALL_STORES], 'readwrite')
  await Promise.all(ALL_STORES.map((s) => tx.objectStore(s).clear()))
  const put = (store: (typeof ALL_STORES)[number], rows?: unknown[]) =>
    (rows ?? []).map((r) => tx.objectStore(store).put(r))
  await Promise.all([
    ...put(STORE, dump.widgets),
    ...put(LOG_STORE, dump.logs),
    ...put(LIBRARY_STORE, dump.library),
    ...put(LINK_STORE, dump.links),
    ...put(STATE_STORE, dump.state),
    // Bundles carry plain items (cloud dumps have no row id) — re-derive it.
    ...put(WIDGET_DATA_STORE, (dump.data ?? [])
      .filter((d) => typeof d?.widgetId === 'string' && typeof d?.key === 'string')
      .map((d) => ({ ...d, id: widgetDataRowId(d.widgetId, d.key) }))),
    ...put(GROUP_LIBRARY_STORE, dump.groups),
    ...put(USAGE_STORE, dump.usage),
    ...put(THUMBNAIL_STORE, dump.thumbnails),
    ...put(SCREEN_LIBRARY_STORE, dump.screenLibrary),
    ...put(WORKSPACE_LIBRARY_STORE, dump.workspaceLibrary),
    ...put(NOTICE_STORE, dump.notices),
    ...put(ATTACHMENT_STORE, dump.attachments)
  ])
  await tx.done
}
