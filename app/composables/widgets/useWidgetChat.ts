// useWidgetChat — the turn-based, connection-aware conversation that builds and
// refines ONE widget. It's the agentic front end of the creator: each user message
// is a fresh streamed request carrying the full thread, and the model decides per
// turn whether to ASK a short clarifying question (plain assistant text) or BUILD
// (a write_widget tool call). A build turn is persisted as a new git-style version
// and bumps `revision`, which WidgetView watches to reload + snapshot the widget.
//
// The thread lives in shared per-widget state (useWidgetGeneration.chatMessages) so
// it survives the prompt panel unmounting — e.g. when a build flips the box to the
// running-widget view and the user later toggles back to keep iterating.

import { computed } from 'vue'
import { useWidgetAI, sanitizeCode } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useConnections } from '~/composables/connections/useConnections'
import { AuthRequiredError } from '~/codegen/credits'
import { buildChatTurn, parseAssistantOptions, lintWidgetCode } from '~/codegen/widgetPrompt'

let _uidCounter = 0
function uid(): string {
  const c: { randomUUID?: () => string } | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  return c?.randomUUID ? c.randomUUID() : `m-${Date.now()}-${++_uidCounter}`
}

export function useWidgetChat(widgetId: () => string) {
  const { chatMessages, generating } = useWidgetGeneration(widgetId())
  const ai = useWidgetAI(widgetId())
  const versions = useWidgetVersions(widgetId)
  const { providerInfo, connectedVenueBriefs, connectedVenueDocs } = useConnections()

  const messages = chatMessages
  const sending = computed(() => generating.value)

  function patch(id: string, changes: Partial<(typeof chatMessages.value)[number]>): void {
    chatMessages.value = chatMessages.value.map((m) => (m.id === id ? { ...m, ...changes } : m))
  }

  /** Send one user message: append the turn, stream the assistant reply, and — if the
   *  model built the widget — persist it as a new version. Resolves to whether a new
   *  version was written (so the host can react, e.g. auto-title on the first build). */
  async function send(text: string): Promise<{ builtVersion: boolean } | null> {
    const t = text.trim()
    if (!t || generating.value) return null

    const userMsg = { id: uid(), role: 'user' as const, content: t }
    const asstId = uid()
    chatMessages.value = [
      ...chatMessages.value,
      userMsg,
      { id: asstId, role: 'assistant', content: '', pending: true }
    ]

    // Build the model context exactly like one-shot generation: capability cards for
    // every venue + authoritative briefs and reference-doc index for the venues this
    // message (and the current code) plausibly targets. Only the CURRENT user turn
    // carries this heavy context; earlier turns replay as plain text.
    await versions.refresh()
    const currentCode = versions.activeVersion.value?.code ?? ''
    const relevantTo = `${t}\n${currentCode}`
    const providers = providerInfo()
    const briefs = await connectedVenueBriefs(relevantTo)
    const briefById = new Map(briefs.map((b) => [b.id, b.brief]))
    const providersWithBriefs = providers.map((p) => (briefById.has(p.id) ? { ...p, brief: briefById.get(p.id) } : p))
    const docIndex = connectedVenueDocs(relevantTo)

    // Prior turns (plain text) + the current user turn (built with context). Skip the
    // still-streaming placeholder and the current user turn (it becomes `latest`).
    const priorTurns = chatMessages.value
      .filter((m) => m.id !== userMsg.id && m.id !== asstId && !m.pending && m.content)
      .map((m) => ({ role: m.role, content: m.content }))
    const latest = {
      role: 'user' as const,
      content: buildChatTurn({ text: t, previousCode: currentCode, providers: providersWithBriefs, docIndex })
    }
    const apiMessages = [...priorTurns, latest]

    try {
      const { text: reply, code, usage } = await ai.chat({
        apiMessages,
        docIndex,
        onText: (full) => patch(asstId, { content: full })
      })
      const { content, options } = parseAssistantOptions(reply)
      patch(asstId, { content: content || reply, options, pending: false })

      if (code) {
        const clean = sanitizeCode(code)
        // Surface a soft warning if the build references an unknown provider or won't
        // parse; the version is still saved (the user can ask for a fix in the next
        // turn) — chat doesn't run the one-shot repair pass.
        const issues = lintWidgetCode(clean, providersWithBriefs)
        await versions.commitGeneratedCode({ prompt: t, code: clean, usage })
        patch(asstId, { builtVersion: true, error: issues.length > 0 })
        return { builtVersion: true }
      }
      return { builtVersion: false }
    } catch (e) {
      // A user cancel (Stop) is not an error: drop the empty placeholder and the user
      // turn so the thread doesn't strand a blank bubble.
      if (generating.value === false && ai.error.value == null) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        return null
      }
      if (e instanceof AuthRequiredError) {
        patch(asstId, { content: '', pending: false, error: true, authRequired: true })
        return null
      }
      patch(asstId, { content: e instanceof Error ? e.message : String(e), pending: false, error: true })
      return null
    }
  }

  /** Clear the conversation thread (fresh start). */
  function reset(): void {
    chatMessages.value = []
  }

  return {
    messages,
    send,
    sending,
    stop: ai.abort,
    reset,
    // Version read/actions the chat panel surfaces (compact history + restore), plus
    // the first-prompt/auto-title hooks — all from the one shared versions instance.
    record: versions.record,
    history: versions.history,
    activeVersion: versions.activeVersion,
    isFirstPrompt: versions.isFirstPrompt,
    refresh: versions.refresh,
    restore: versions.restore,
    generateTitle: versions.generateTitle,
    error: ai.error
  }
}
