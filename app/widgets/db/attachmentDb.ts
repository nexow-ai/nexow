// IndexedDB persistence for widget Attachments — a lightweight, non-versioned
// declaration that a widget is wired to a data Connection or a deployed Backend
// (`bot` / `agent` are the pre-conversion kinds, still read so an old attachment
// keeps its label and its `bot:<id>` topic; new picks are `backend`). Unlike a
// Link (linkDb.ts), an attachment carries no AI-generated glue code and no version
// history: it just records what the widget's OWN generated code was (re)built to
// use, so the Links tab can show "this widget listens to Bot X" and let the user
// manage it (enable/disable, remove) the same way a Link can be. Stored in the
// shared 'nexow-widgets' DB (the `attachments` store, see widgetDb.getDb) so
// cascade-delete on widget removal runs against the same connection.

import { getDb, newId } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'

export type AttachmentKind = 'connection' | 'bot' | 'agent' | 'backend'

export interface WidgetAttachment {
  id: string
  widgetId: string
  kind: AttachmentKind
  /** Venue id (connection) | widget id (backend) | bot.id | agent.id (legacy). */
  targetId: string
  /** Display name snapshot, so a since-deleted bot/agent still shows something. */
  label: string
  /** Disabled attachments stay stored but drop out of future rebuild instructions. */
  enabled: boolean
  createdAt: number
  updatedAt: number
}

/** A source pick not yet turned into a WidgetAttachment — staged in the Links tab's
 *  Sources picker until "Rebuild widget" persists it (see LinksRebuildBar.vue). Kept
 *  here (not per-component) so LinksSourcePicker/LinksRebuildBar/LinksTabList share
 *  one shape instead of three near-identical local ones. */
export interface StagedAttachment {
  kind: AttachmentKind
  targetId: string
  label: string
  /** The bus topic a backend emits on (`bot:<id>` for a converted bot, `agent:<id>`
   *  for a converted agent, `app:<widgetId>` otherwise) — what the rebuild
   *  instruction tells the model to ctx.on(). Legacy kinds derive it from the kind. */
  topic?: string
}

const ATTACHMENT_STORE = 'attachments'

export async function getAllAttachments(): Promise<WidgetAttachment[]> {
  if (isCloudMode()) return cloud.getAllAttachments()
  const rows: WidgetAttachment[] = await (await getDb()).getAll(ATTACHMENT_STORE)
  return rows.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Attachments belonging to a single widget. Uses the widgetId index instead of
 *  scanning + filtering the whole store. */
export async function getAttachmentsForWidget(widgetId: string): Promise<WidgetAttachment[]> {
  if (isCloudMode()) return cloud.getAttachmentsForWidget(widgetId)
  const rows: WidgetAttachment[] = await (await getDb()).getAllFromIndex(
    ATTACHMENT_STORE,
    'widgetId',
    widgetId
  )
  return rows.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function addAttachment(input: {
  widgetId: string
  kind: AttachmentKind
  targetId: string
  label: string
}): Promise<WidgetAttachment> {
  if (isCloudMode()) return cloud.addAttachment(input)
  const now = Date.now()
  const attachment: WidgetAttachment = {
    id: newId(),
    widgetId: input.widgetId,
    kind: input.kind,
    targetId: input.targetId,
    label: input.label,
    enabled: true,
    createdAt: now,
    updatedAt: now
  }
  await (await getDb()).put(ATTACHMENT_STORE, attachment)
  return attachment
}

export async function setAttachmentEnabled(id: string, enabled: boolean): Promise<void> {
  if (isCloudMode()) return cloud.setAttachmentEnabled(id, enabled)
  const database = await getDb()
  const row: WidgetAttachment | undefined = await database.get(ATTACHMENT_STORE, id)
  if (!row) return
  row.enabled = enabled
  row.updatedAt = Date.now()
  await database.put(ATTACHMENT_STORE, row)
}

/** Refresh the label snapshot (e.g. the bot/agent was renamed since attaching). */
export async function renameAttachment(id: string, label: string): Promise<void> {
  if (isCloudMode()) return cloud.renameAttachment(id, label)
  const database = await getDb()
  const row: WidgetAttachment | undefined = await database.get(ATTACHMENT_STORE, id)
  if (!row) return
  row.label = label
  row.updatedAt = Date.now()
  await database.put(ATTACHMENT_STORE, row)
}

export async function deleteAttachment(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteAttachment(id)
  await (await getDb()).delete(ATTACHMENT_STORE, id)
}

/** Cascade helper (also done inline in widgetDb.deleteWidgetRecord). Uses the
 *  widgetId index and a single transaction. */
export async function deleteAttachmentsForWidget(widgetId: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteAttachmentsForWidget(widgetId)
  const database = await getDb()
  const tx = database.transaction(ATTACHMENT_STORE, 'readwrite')
  const ids = await tx.store.index('widgetId').getAllKeys(widgetId)
  for (const id of ids) await tx.store.delete(id)
  await tx.done
}
