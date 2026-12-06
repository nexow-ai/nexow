// Copilot conversations on disk: the debounced save, the AI-named title, and the
// repair of a transcript whose last turn never settled. Part of useCopilot.

import type { Ref } from 'vue'
import { generateTitle } from '~/composables/codegen/useAnthropicStream'
import { copilotUid, type CopilotConversation, type CopilotMessage, type CopilotPart } from '~/copilot/copilotTypes'
import { saveConversation } from '~/copilot/copilotDb'
import type { CopilotSession } from '~/copilot/copilotSessions'
import { compactCrewEvents } from '~/copilot/copilotEvents'
import type { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'

// Debounced-persist timers keyed by conversation id, kept out of reactive state.
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** A conversation loaded from storage whose last assistant turn never settled — the
 *  tab reloaded while it was streaming — is decorated: its still-running steps are
 *  closed and an "interrupted" card is appended (any widgets it had started building
 *  finish server-side via the widgets:build sweep and appear on the canvas). Returns
 *  the decorated messages, or null when the tail is already settled. */
export function decorateStaleRun(msgs: CopilotMessage[]): CopilotMessage[] | null {
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== 'assistant' || last.status !== 'running') return null
  const events = (last.events ?? []).map((e) =>
    (e.type === 'tool' || e.type === 'search') && e.status === 'running' ? { ...e, status: 'error' as const } : e
  )
  if (!events.some((e) => e.type === 'interrupted')) {
    events.push({ id: copilotUid(), type: 'interrupted' })
  }
  return msgs.map((m, i) => (i === msgs.length - 1 ? { ...m, status: 'error' as const, events } : m))
}

export interface ConversationPersistenceContext {
  t: (key: string, named?: Record<string, unknown>) => string
  copilotPrefs: ReturnType<typeof useCopilotPrefs>['prefs']
  conversations: Ref<CopilotConversation[]>
}

export function createConversationPersistence(x: ConversationPersistenceContext) {
  const { t, copilotPrefs, conversations } = x

  function schedulePersist(session: CopilotSession) {
    if (!import.meta.client) return
    const prev = persistTimers.get(session.id)
    if (prev) clearTimeout(prev)
    persistTimers.set(session.id, setTimeout(() => {
      persistTimers.delete(session.id)
      void persistSession(session)
    }, 600))
  }

  async function persistSession(session: CopilotSession) {
    if (!import.meta.client || session.discarded || session.messages.value.length === 0) return
    const firstUser = session.messages.value.find((m) => m.role === 'user' && !m.summary)
    const titleSrc = firstUser?.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text
    // The AI-named title (see requestConversationTitle) wins once it lands; until then
    // — or if naming failed — the raw first-line truncation keeps the row readable.
    const title = session.aiTitle?.trim() || (titleSrc?.trim() || t('copilot.untitled')).slice(0, 60)
    const now = Date.now()
    const existing = conversations.value.find((c) => c.id === session.id)
    const conv: CopilotConversation = {
      id: session.id,
      title,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      // Crew lanes are stored with their reasoning and tool payloads cut (the live view
      // keeps the full text) — eight lanes of tool results would swell the one doc.
      messages: session.messages.value.map((m) => {
        const events = m.events ? compactCrewEvents(m.events) : m.events
        return events === m.events ? m : { ...m, events }
      }),
      reasoningLevel: session.reasoningLevel ?? copilotPrefs.value.reasoningLevel,
      usage: session.usage.value
    }
    await saveConversation(conv)
    conversations.value = [conv, ...conversations.value.filter((c) => c.id !== conv.id)]
  }

  /**
   * Name a conversation from its opening message. Reuses the exact same
   * `generateTitle()` service already used to auto-name widgets and links (fast
   * model, refusal-proof fallback, its own credit accounting) — no bespoke Copilot
   * naming path. Deliberately fire-and-forget: the caller doesn't await this, so a
   * slow or failed naming call can never delay the turn it's naming. Resolves into
   * `session.aiTitle`, which persistSession prefers over the raw truncation the next
   * time it runs (called again here to flush the new title immediately rather than
   * waiting for the next 600ms-debounced persist).
   */
  function requestConversationTitle(session: CopilotSession, prompt: string) {
    generateTitle(prompt)
      .then((title) => {
        const clean = title.trim()
        if (!clean || session.discarded) return
        session.aiTitle = clean
        void persistSession(session)
      })
      .catch(() => {})
  }

  return { schedulePersist, persistSession, requestConversationTitle }
}
