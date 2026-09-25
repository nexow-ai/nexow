// Edit and delete in a private thread, shared by the 1:1 and the group chat so
// both behave the same (0155).
//
// The thread hands in its own edit/remove calls and its composer draft. Editing
// happens in place, WhatsApp-style: the composer takes the message's text under
// an "Editing message" banner, Enter saves, Escape or the banner's cross puts
// back whatever was being typed before. Deleting for everyone asks first; hiding
// a message for yourself does not.

import { ref, type Ref } from 'vue'
import { notify } from '~/utils/notify'
import { messageActions, type ActionableMessage } from '~/utils/community/messageActions'

export interface EditableMessage extends ActionableMessage {
  id: string
}

interface ThreadApi {
  edit: (id: string, body: string) => Promise<{ error?: string }>
  remove: (id: string, forEveryone: boolean) => Promise<{ error?: string }>
}

export function useMessageEditing(api: ThreadApi, draft: Ref<string>, options: { focus?: () => void } = {}) {
  const { t } = useI18n({ useScope: 'global' })
  const auth = useAuth()

  /** The message being edited, and the draft it pushed aside. */
  const editing = ref<{ id: string, before: string } | null>(null)
  /** The message waiting on "Delete for everyone?". */
  const confirmingDelete = ref<string | null>(null)
  const saving = ref(false)

  function menuItems(message: EditableMessage) {
    const can = messageActions(message, auth.userId.value)
    const first: { label: string, icon: string, onSelect: () => void }[] = []
    if (can.copy) first.push({ label: t('account.messages.copy'), icon: 'i-lucide-copy', onSelect: () => void copy(message.body) })
    if (can.edit) first.push({ label: t('account.messages.edit'), icon: 'i-lucide-pencil', onSelect: () => startEdit(message) })
    const second: { label: string, icon: string, color?: 'error', onSelect: () => void }[] = [
      { label: t('account.messages.deleteForMe'), icon: 'i-lucide-eye-off', onSelect: () => void remove(message.id, false) }
    ]
    if (can.deleteForEveryone) {
      second.push({
        label: t('account.messages.deleteForEveryone'),
        icon: 'i-lucide-trash-2',
        color: 'error',
        onSelect: () => { confirmingDelete.value = message.id }
      })
    }
    return first.length ? [first, second] : [second]
  }

  async function copy(body: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(body)
      notify({ level: 'success', title: t('account.messages.copied') })
    } catch {
      notify({ level: 'error', title: t('account.messages.actionFailed') })
    }
  }

  function startEdit(message: EditableMessage): void {
    editing.value = { id: message.id, before: editing.value?.before ?? draft.value }
    draft.value = message.body
    options.focus?.()
  }

  function cancelEdit(): void {
    if (!editing.value) return
    draft.value = editing.value.before
    editing.value = null
  }

  /** Saves the edit in the composer. False leaves the composer as it is. */
  async function saveEdit(): Promise<boolean> {
    const target = editing.value
    if (!target || saving.value) return false
    saving.value = true
    try {
      const { error } = await api.edit(target.id, draft.value)
      if (error) {
        notify({
          level: 'error',
          title: /window has passed/.test(error) ? t('account.messages.editWindowPassed') : t('account.messages.editFailed')
        })
        return false
      }
      draft.value = target.before
      editing.value = null
      return true
    } finally {
      saving.value = false
    }
  }

  async function remove(id: string, forEveryone: boolean): Promise<void> {
    if (editing.value?.id === id) cancelEdit()
    const { error } = await api.remove(id, forEveryone)
    if (error) {
      notify({
        level: 'error',
        title: /window has passed/.test(error) ? t('account.messages.deleteWindowPassed') : t('account.messages.deleteFailed')
      })
    }
  }

  function confirmDelete(): void {
    const id = confirmingDelete.value
    confirmingDelete.value = null
    if (id) void remove(id, true)
  }

  return { editing, confirmingDelete, saving, menuItems, startEdit, cancelEdit, saveEdit, confirmDelete }
}
