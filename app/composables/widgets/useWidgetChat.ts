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
import type { WidgetChatMessage } from '~/widgets/db'
import { useWidgetAI, sanitizeCode } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useConnections } from '~/composables/connections/useConnections'
import { AiUnavailableError, AuthRequiredError } from '~/codegen/credits'
import { totalTokens } from '~/codegen/usage'
import { buildChatTurn, parseAssistantOptions, lintWidgetCode } from '~/codegen/widgetPrompt'
import { getWidgetRecord, setWidgetChat } from '~/widgets/db'

let _uidCounter = 0
function uid(): string {
  const c: { randomUUID?: () => string } | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  return c?.randomUUID ? c.randomUUID() : `m-${Date.now()}-${++_uidCounter}`
}

/** The synthetic in-memory bubble shown while a DETACHED build (background job) is
 *  running for the widget. Pending, so persist() never stores it. */
export const BACKGROUND_BUILD_MSG_ID = 'background-build'

export function useWidgetChat(widgetId: () => string) {
  const { chatMessages, generating } = useWidgetGeneration(widgetId())
  const ai = useWidgetAI(widgetId())
  const versions = useWidgetVersions(widgetId)
  const { prefs } = useWidgetChatPrefs(widgetId)
  const builds = useWidgetBuildState()
  const { providerInfo, connectedVenueBriefs, connectedVenueDocs } = useConnections()

  const messages = chatMessages
  const sending = computed(() => generating.value)
  /** A detached (server-side) build is running for this widget — started here before
   *  a disconnect, or on another device entirely. */
  const backgroundBuilding = computed(() => !!builds.value[widgetId()] && !generating.value)

  function patch(id: string, changes: Partial<(typeof chatMessages.value)[number]>): void {
    chatMessages.value = chatMessages.value.map((m) => (m.id === id ? { ...m, ...changes } : m))
  }

  /** Persist the settled thread (recorded actions + reasoning + version links) onto
   *  the widget record so it survives reloads and rides the cloud snapshot. The
   *  `pending`/`retryable` transients are dropped — only durable turns are stored. */
  function persist(): void {
    const durable = chatMessages.value
      .filter((m) => !m.pending)
      .map((m) => {
        const copy = { ...m }
        delete copy.pending
        delete copy.retryable
        return copy
      })
    void setWidgetChat(widgetId(), durable).catch(() => {
      // setWidgetChat already surfaces storage failures; keep fire-and-forget
      // persistence from becoming an unhandled promise rejection in the console.
    })
  }

  /** Decorate a persisted thread for display: settle flags, then synthesize the
   *  tail. A thread ending on a user turn either has a DETACHED build still running
   *  (→ a pending "building in the background" bubble) or was cut off before the
   *  turn settled (→ a retryable "interrupted" card — never a silently unanswered
   *  question). */
  function decorate(stored: WidgetChatMessage[]): WidgetChatMessage[] {
    const thread = stored.map((m) => ({ ...m, pending: false }))
    const last = thread[thread.length - 1]
    if (last?.role !== 'user' || generating.value) return thread
    if (builds.value[widgetId()]) {
      thread.push({ id: BACKGROUND_BUILD_MSG_ID, role: 'assistant', content: '', pending: true })
    } else {
      thread.push({ id: uid(), role: 'assistant', content: '', pending: false, error: true, retryable: true, interrupted: true })
    }
    return thread
  }

  /** Identity of the settled conversation, ignoring transients (pending bubbles,
   *  synthesized interrupted cards) — the signal for "did someone else settle a
   *  turn we haven't seen?". */
  function settledIds(msgs: WidgetChatMessage[]): string {
    return msgs
      .filter((m) => !m.pending && !m.interrupted)
      .map((m) => m.id)
      .join('|')
  }

  /**
   * Hydrate the thread from the store — and RECONCILE when it's already in memory.
   * A background build finishing (or another device settling a turn) rewrites the
   * persisted record while this tab holds a stale copy; adopting the stored thread
   * whenever its settled turns differ keeps every device converged. Skipped while a
   * LOCAL turn is live (it owns the thread and persists on settle). Idempotent and
   * cheap — callers ping it freely (mount, job transitions, store-change pings).
   */
  async function hydrate(): Promise<void> {
    if (generating.value) return
    const rec = await getWidgetRecord(widgetId())
    const stored = rec?.chat ?? []
    if (!chatMessages.value.length) {
      if (stored.length) chatMessages.value = decorate(stored)
      return
    }
    // A real local pending turn (not our synthetic background bubble) owns the thread.
    if (chatMessages.value.some((m) => m.pending && m.id !== BACKGROUND_BUILD_MSG_ID)) return
    if (stored.length && settledIds(stored) !== settledIds(chatMessages.value)) {
      chatMessages.value = decorate(stored)
      return
    }
    // Same settled turns — but the TAIL may need to flip (job appeared → pending
    // bubble; job settled with no result → interrupted card; and vice versa).
    const decorated = decorate(stored.length ? stored : chatMessages.value.filter((m) => !m.pending && !m.interrupted))
    if (settledIds(decorated) === settledIds(chatMessages.value)) {
      const lastNow = chatMessages.value[chatMessages.value.length - 1]
      const lastNext = decorated[decorated.length - 1]
      const nowTail = lastNow?.id === BACKGROUND_BUILD_MSG_ID ? 'building' : lastNow?.interrupted ? 'interrupted' : 'settled'
      const nextTail = lastNext?.id === BACKGROUND_BUILD_MSG_ID ? 'building' : lastNext?.interrupted ? 'interrupted' : 'settled'
      if (nowTail !== nextTail) chatMessages.value = decorated
    }
  }

  /** Send one user message: append the turn, stream the assistant reply, and — if the
   *  model built the widget — persist it as a new version. Resolves to whether a new
   *  version was written (so the host can react, e.g. auto-title on the first build). */
  async function send(text: string): Promise<{ builtVersion: boolean } | null> {
    const t = text.trim()
    // One turn at a time — including a detached background build for this widget.
    if (!t || generating.value || builds.value[widgetId()]) return null

    const userMsg = { id: uid(), role: 'user' as const, content: t }
    const asstId = uid()
    chatMessages.value = [
      ...chatMessages.value,
      userMsg,
      { id: asstId, role: 'assistant', content: '', pending: true }
    ]
    // Persist the user turn NOW (persist drops the pending placeholder): if the
    // tab/device dies mid-build, the conversation survives the reload — hydrate()
    // then offers an "interrupted, retry" card instead of a blank widget.
    persist()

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

    // Wall-clock for THIS turn: what the user actually waits, so the cost of turning
    // reasoning on is visible next to the tokens it spent.
    const startedAt = Date.now()

    try {
      const { text: reply, code, usage, thinking, actions } = await ai.chat({
        apiMessages,
        docIndex,
        // Platform mode records a durable build job under this widget: a disconnect
        // mid-build requeues the turn server-side instead of losing it.
        userText: t,
        // The dial maps onto the AI layer's two flags: fast skips extended thinking,
        // deep raises the output effort, balanced is thinking at the model's default.
        fast: prefs.value.reasoningLevel === 'fast',
        deepThink: prefs.value.reasoningLevel === 'deep',
        webSearch: prefs.value.webSearch,
        onText: (full) => patch(asstId, { content: full })
      })
      const { content, options } = parseAssistantOptions(reply)
      // Store the recorded actions + reasoning on the message so the transcript of
      // what the agent DID (recognized connectors, web searches) survives — not just
      // the live feed. Empty arrays/strings are dropped to keep the record lean.
      patch(asstId, {
        content: content || reply,
        options,
        pending: false,
        actions: actions.length ? actions : undefined,
        thinking: thinking.trim() || undefined,
        usage: usage && totalTokens(usage) > 0 ? usage : undefined,
        durationMs: Date.now() - startedAt
      })

      if (code) {
        const clean = sanitizeCode(code)
        // Surface a soft warning if the build references an unknown provider or won't
        // parse; the version is still saved (the user can ask for a fix in the next
        // turn) — chat doesn't run the one-shot repair pass.
        const issues = lintWidgetCode(clean, providersWithBriefs)
        await versions.commitGeneratedCode({ prompt: t, code: clean, usage })
        // The just-committed version is now active — link the message to it (short id
        // + timestamp + click-to-render) and stamp the build time onto the message so
        // it survives even if that version is later pruned from history.
        const built = versions.activeVersion.value
        patch(asstId, {
          builtVersion: true,
          versionId: built?.id,
          builtAt: built?.createdAt,
          error: issues.length > 0
        })
        persist()
        return { builtVersion: true }
      }
      persist()
      return { builtVersion: false }
    } catch (e) {
      // A user cancel (Stop) is not an error: drop the empty placeholder and the user
      // turn so the thread doesn't strand a blank bubble. The user turn was already
      // persisted at send time — retract it from the stored copy too.
      if (generating.value === false && ai.error.value == null) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        persist()
        return null
      }
      if (e instanceof AuthRequiredError) {
        patch(asstId, { content: '', pending: false, error: true, authRequired: true })
        persist()
        return null
      }
      // The AI provider is down / out of funds / rate-limiting. Nothing was charged and
      // there's nothing for the user to fix, so show the "service unavailable" card
      // (retryable) rather than relaying the provider's misleading billing wording.
      if (e instanceof AiUnavailableError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, aiUnavailable: true })
        persist()
        return null
      }
      // A transport/network failure is transient — flag it retryable so the UI can
      // offer a Retry button instead of a dead end.
      patch(asstId, { content: e instanceof Error ? e.message : String(e), pending: false, error: true, retryable: true })
      persist()
      return null
    }
  }

  /** Retry the last turn (after a transient failure): drop the failed assistant
   *  reply and its user message, then resend that message so a fresh turn runs. */
  async function retry(): Promise<{ builtVersion: boolean } | null> {
    if (generating.value || builds.value[widgetId()]) return null
    // Walk back to the most recent user message (the turn that failed is last).
    let idx = -1
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      if (chatMessages.value[i]!.role === 'user') { idx = i; break }
    }
    if (idx < 0) return null
    const text = chatMessages.value[idx]!.content
    // Remove that user message and everything after it (the failed assistant bubble);
    // send() re-appends a clean pair.
    chatMessages.value = chatMessages.value.slice(0, idx)
    return send(text)
  }

  /** Clear the conversation thread (fresh start), including the persisted copy. */
  function reset(): void {
    chatMessages.value = []
    persist()
  }

  /** Pull the last user prompt back into the composer: drop that message and
   *  everything after it so the user can edit and resend. */
  function editLastPrompt(): string | null {
    if (generating.value) return null
    let idx = -1
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      if (chatMessages.value[i]!.role === 'user') { idx = i; break }
    }
    if (idx < 0) return null
    const text = chatMessages.value[idx]!.content
    chatMessages.value = chatMessages.value.slice(0, idx)
    persist()
    return text
  }

  return {
    messages,
    send,
    retry,
    editLastPrompt,
    hydrate,
    sending,
    backgroundBuilding,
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
