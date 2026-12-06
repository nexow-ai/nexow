// Per-widget runtime state (ctx.setState) and the durable key/value items (ctx.store).

import { safeIdbWrite } from '~/utils/persistence/safeStorage'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import * as collab from '~/sync/collabDb'
import { STATE_STORE, WIDGET_DATA_STORE, _collab, db } from './connection'

// ---------------------------------------------------------------------------
// Per-widget runtime state — the small JSON-safe object a widget persists via
// ctx.setState(), restored across reloads (and, best-effort, regenerations).
// Keyed by widget id, so a deployed copy starts fresh and library entries (which
// are reusable templates) carry no state.
// ---------------------------------------------------------------------------

export interface WidgetStateRecord {
  widgetId: string
  state: Record<string, unknown>
}

/** The widget's persisted runtime state, or `{}` if none. */
export async function getWidgetState(widgetId: string): Promise<Record<string, unknown>> {
  if (_collab(widgetId)) return collab.getWidgetState(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.getWidgetState(widgetId)
  const rec: WidgetStateRecord | undefined = await (await db()).get(STATE_STORE, widgetId)
  return rec?.state ?? {}
}

/** Replace a widget's persisted runtime state. Callers fire-and-forget this, so a
 *  failed write is surfaced (toast + console) rather than left as an unhandled
 *  promise rejection. */
export async function setWidgetState(widgetId: string, state: Record<string, unknown>): Promise<void> {
  if (_collab(widgetId)) return collab.setWidgetState(_collab(widgetId)!, widgetId, state)
  if (isCloudMode()) return cloud.setWidgetState(widgetId, state)
  await safeIdbWrite((await db()).put(STATE_STORE, { widgetId, state }), 'widget state')
}

/** Forget a widget's persisted runtime state. */
export async function deleteWidgetState(widgetId: string): Promise<void> {
  if (_collab(widgetId)) return collab.deleteWidgetState(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.deleteWidgetState(widgetId)
  await (await db()).delete(STATE_STORE, widgetId)
}

// ---------------------------------------------------------------------------
// Durable per-widget key/value items (ctx.store)
// ---------------------------------------------------------------------------

/** One ctx.store item. Unlike ctx.setState's single churny blob, every key is
 *  its own row/doc, so authored content survives concurrent edits per item. */
export interface WidgetDataItem {
  widgetId: string
  key: string
  value: unknown
  updatedAt: number
}

/** IDB row id — NUL join can't collide with either part. */
export function widgetDataRowId(widgetId: string, key: string): string {
  return `${widgetId}\u0000${key}`
}

export type WidgetDataRow = WidgetDataItem & { id: string }

export function rowToItem(row: WidgetDataRow): WidgetDataItem {
  const { id: _id, ...item } = row
  return item
}

export async function listWidgetData(widgetId: string): Promise<WidgetDataItem[]> {
  if (_collab(widgetId)) return collab.listWidgetData(_collab(widgetId)!, widgetId)
  if (isCloudMode()) return cloud.listWidgetData(widgetId)
  const rows = (await (await db()).getAllFromIndex(WIDGET_DATA_STORE, 'widgetId', widgetId)) as WidgetDataRow[]
  return rows.map(rowToItem).sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
}

export async function getWidgetDataItem(widgetId: string, key: string): Promise<WidgetDataItem | null> {
  if (_collab(widgetId)) return collab.getWidgetDataItem(_collab(widgetId)!, widgetId, key)
  if (isCloudMode()) return cloud.getWidgetDataItem(widgetId, key)
  const row = (await (await db()).get(WIDGET_DATA_STORE, widgetDataRowId(widgetId, key))) as WidgetDataRow | undefined
  return row ? rowToItem(row) : null
}

export async function putWidgetDataItem(item: WidgetDataItem): Promise<void> {
  if (_collab(item.widgetId)) return collab.putWidgetDataItem(_collab(item.widgetId)!, item)
  if (isCloudMode()) return cloud.putWidgetDataItem(item)
  const row: WidgetDataRow = { ...item, id: widgetDataRowId(item.widgetId, item.key) }
  await safeIdbWrite((await db()).put(WIDGET_DATA_STORE, row), 'widget data')
}

export async function deleteWidgetDataItem(widgetId: string, key: string): Promise<void> {
  if (_collab(widgetId)) return collab.deleteWidgetDataItem(_collab(widgetId)!, widgetId, key)
  if (isCloudMode()) return cloud.deleteWidgetDataItem(widgetId, key)
  await (await db()).delete(WIDGET_DATA_STORE, widgetDataRowId(widgetId, key))
}
