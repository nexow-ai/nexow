// "Went well" / "Report" state for the transcript's build turns — moved out of
// PromptChat verbatim. Like is one click, no modal: POSTs straight to /api/widgets/like
// and remembers the id here so the button flips to its checked state. Session-only,
// like the report flow's own lack of persisted state — a reload shows the button
// unchecked again even though the server already has the row (its unique constraint
// keeps a repeat click from writing a duplicate). Shared per widget so every transcript
// row of the same widget agrees.

import { ref } from 'vue'
import type { WidgetChatMessage } from '~/widgets/db'
import { notify } from '~/utils/notify'

export function useWidgetChatFeedback(widgetId: () => string) {
  const likedMessageIds = useState<Set<string>>(`nexow-widget-liked-${widgetId()}`, () => new Set())
  const likingMessageIds = ref<Set<string>>(new Set())
  const reportModalOpen = ref(false)
  const reportTarget = ref<WidgetChatMessage | null>(null)

  async function likeBuild(m: WidgetChatMessage, failedTitle: string) {
    if (!m.versionId || likedMessageIds.value.has(m.id) || likingMessageIds.value.has(m.id)) return
    likingMessageIds.value = new Set(likingMessageIds.value).add(m.id)
    try {
      await $fetch<unknown>('/api/widgets/like', {
        method: 'POST',
        body: { widgetId: widgetId(), messageId: m.id, turnId: m.turnId, versionId: m.versionId }
      })
      likedMessageIds.value = new Set(likedMessageIds.value).add(m.id)
    } catch (err) {
      notify({ level: 'error', title: failedTitle, description: err instanceof Error ? err.message : String(err) })
    } finally {
      const next = new Set(likingMessageIds.value)
      next.delete(m.id)
      likingMessageIds.value = next
    }
  }

  function openReportModal(m: WidgetChatMessage) {
    reportTarget.value = m
    reportModalOpen.value = true
  }

  return { likedMessageIds, likingMessageIds, likeBuild, reportModalOpen, reportTarget, openReportModal }
}
