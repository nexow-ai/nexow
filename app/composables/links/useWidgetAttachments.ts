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

  async function create(input: {
    widgetId: string
    kind: AttachmentKind
    targetId: string
    label: string
  }): Promise<WidgetAttachment> {
    const attachment = await addAttachment(input)
    await commit()
    return attachment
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

  return { attachments, load, attachmentsFor, create, setEnabled, remove, removeForWidget }
}
