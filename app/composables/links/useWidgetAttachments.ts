// Reactive store + actions for widget Attachments (declared Connection/Bot/Agent
// wiring — see attachmentDb.ts for why this is a separate, lighter model than Link).
// Mirrors useLinks.ts's shape so the two read/write the same way from the Links tab,
// but there is no AI generation here: an attachment is a record of what a rebuild
// already taught the widget's code to do, not code of its own.

import { computed } from 'vue'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'
import {
  addAttachment,
  deleteAttachment,
  deleteAttachmentsForWidget,
  getAllAttachments,
  getAttachmentsForWidget,
  renameAttachment,
  setAttachmentEnabled,
  type AttachmentKind,
  type WidgetAttachment
} from '~/widgets/db/attachmentDb'

// Registers the cross-tab attachments subscriber only once, however many components
// use the composable — mirrors _linksCrossTabBound in useLinks.ts.
let _attachmentsCrossTabBound = false

export function useWidgetAttachments() {
  const attachments = useState<WidgetAttachment[]>('nexow-widget-attachments', () => [])

  async function load() {
    if (import.meta.client) attachments.value = await getAllAttachments()
  }

  // Reload after a LOCAL mutation, then tell other tabs so their in-memory list
  // (which can't observe our IndexedDB write) refreshes too — reload/LWW, not a merge.
  async function commit() {
    await load()
    broadcastStoreChange('attachments')
  }

  // Another tab (or a remote device, via replicator.ts's PING_BY_COLLECTION) mutated
  // the attachments store → reload ours. Registered once; the plain load() (no
  // re-broadcast) keeps it loop-free.
  if (import.meta.client && !_attachmentsCrossTabBound) {
    _attachmentsCrossTabBound = true
    onStoreChange('attachments', () => {
      void load()
    })
  }

  /** Attachments belonging to a widget, newest first. */
  function attachmentsFor(widgetId: string) {
    return computed(() => attachments.value.filter((a) => a.widgetId === widgetId))
  }

  /**
   * Declare that a widget is wired to a source — UPSERT, not insert. (widgetId, kind,
   * targetId) is the real identity of an attachment: rebuilding a widget against the
   * same bot twice teaches its code the same thing twice, it does not create a second
   * wire. Inserting blindly left the "My wiring" list with duplicate rows whose
   * enable/remove switches each governed half the truth. Re-attaching instead refreshes
   * the label snapshot (the bot may have been renamed since) and re-enables the row,
   * which is exactly what the user just asked for by rebuilding against it.
   *
   * Reads the DB rather than the reactive list so it is correct even before load().
   */
  async function create(input: {
    widgetId: string
    kind: AttachmentKind
    targetId: string
    label: string
  }): Promise<WidgetAttachment> {
    const existing = (await getAttachmentsForWidget(input.widgetId)).find(
      (a) => a.kind === input.kind && a.targetId === input.targetId
    )
    const attachment = existing ?? (await addAttachment(input))
    if (existing) {
      if (existing.label !== input.label) await renameAttachment(existing.id, input.label)
      if (!existing.enabled) await setAttachmentEnabled(existing.id, true)
    }
    await commit()
    return attachments.value.find((a) => a.id === attachment.id) ?? attachment
  }

  /** Re-snapshot the display name after the bot/agent behind it was renamed. The row
   *  stores a label copy so a since-deleted target still shows something (see
   *  attachmentDb), which also means a live rename never reached it — the Links tab
   *  reads the current name from the inventory and heals the stored row through here. */
  async function refreshLabel(id: string, label: string) {
    const next = label.trim()
    const current = attachments.value.find((a) => a.id === id)
    if (!next || !current || current.label === next) return
    await renameAttachment(id, next)
    await commit()
  }

  async function setEnabled(id: string, enabled: boolean) {
    await setAttachmentEnabled(id, enabled)
    await commit()
  }

  async function remove(id: string) {
    await deleteAttachment(id)
    await commit()
  }

  async function removeForWidget(widgetId: string) {
    await deleteAttachmentsForWidget(widgetId)
    await commit()
  }

  return { attachments, load, attachmentsFor, create, refreshLabel, setEnabled, remove, removeForWidget }
}
