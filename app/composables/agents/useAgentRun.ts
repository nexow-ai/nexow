// Runs an Agent as a live chat — the thing that makes the builder "workable" now,
// before the deferred Cloudflare Worker runtime. The browser talks straight to
// Anthropic with the user's own key (private/BYOK mode: the same createBrowserAnthropic
// transport codegen uses), so nothing leaves the device — faithful to the Agents
// feature being local-first with no server round-trip.
//
// The system prompt + model come from the pure runContract (composed from the
// agent's enabled harness). Conversation is in-memory and session-scoped, keyed by
// agent id in useState so every open of the composable shares one transcript per
// agent (in-memory only, like Copilot — no reason to persist a test chat). Each
// completed turn records a usage event (kind 'agent') like every other AI path.

import type { Agent } from '~/agents/contract'
import {
  AGENT_RUN_MAX_TOKENS,
  composeSystemPrompt,
  resolveRunModel,
  type AgentChatMessage
} from '~/agents/runContract'
import { useApiKey, createBrowserAnthropic } from '~/composables/codegen/useApiKey'
import { cachedSystem } from '~/codegen/config'
import { usageFromMessage } from '~/codegen/usage'
import { recordUsage } from '~/composables/account/useUsage'

export type AgentRunStatus = 'idle' | 'streaming' | 'error'

/** Per-agent AbortControllers. Kept at module scope (not in useState) because an
 *  AbortController is neither serializable nor something to make reactive. */
const controllers = new Map<string, AbortController>()

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.round(Math.random() * 1e9)}`
}

export function useAgentRun() {
  const { t } = useI18n()
  const { mode, apiKey, hasKey, whenHydrated } = useApiKey()

  // agent id → transcript / status. Shared across every component instance.
  const chats = useState<Record<string, AgentChatMessage[]>>('agent-run-chats', () => ({}))
  const statuses = useState<Record<string, AgentRunStatus>>('agent-run-status', () => ({}))

  function messagesFor(id: string): AgentChatMessage[] {
    return chats.value[id] ?? []
  }
  function statusFor(id: string): AgentRunStatus {
    return statuses.value[id] ?? 'idle'
  }

  function setMessages(id: string, list: AgentChatMessage[]) {
    chats.value = { ...chats.value, [id]: list }
  }
  function setStatus(id: string, status: AgentRunStatus) {
    statuses.value = { ...statuses.value, [id]: status }
  }

  /** Send a user turn and stream the agent's reply. No-op while already streaming
   *  or when the text is blank. */
  async function send(agent: Agent, text: string): Promise<void> {
    const body = text.trim()
    if (!body || statusFor(agent.id) === 'streaming') return

    await whenHydrated()
    if (!hasKey.value) {
      // Surface the missing-key state inline as a failed assistant turn so the
      // (real) chat still feels responsive and points at the fix.
      setMessages(agent.id, [
        ...messagesFor(agent.id),
        { id: uid(), role: 'user', content: body },
        { id: uid(), role: 'assistant', content: t('agents.run.needKeyInline'), error: true }
      ])
      setStatus(agent.id, 'error')
      return
    }

    const userMsg: AgentChatMessage = { id: uid(), role: 'user', content: body }
    const assistantMsg: AgentChatMessage = { id: uid(), role: 'assistant', content: '' }
    setMessages(agent.id, [...messagesFor(agent.id), userMsg, assistantMsg])
    setStatus(agent.id, 'streaming')

    // The reactive copy of the assistant message we mutate as deltas arrive.
    const live = () => messagesFor(agent.id).find((m) => m.id === assistantMsg.id)
    const paint = (content: string, error = false) => {
      const list = messagesFor(agent.id).map((m) =>
        m.id === assistantMsg.id ? { ...m, content, error } : m
      )
      setMessages(agent.id, list)
    }

    // The full turn history sent to the model: exclude the empty placeholder and
    // any prior failed turns (don't feed "Run failed…" back to the model).
    const history = messagesFor(agent.id)
      .filter((m) => m.id !== assistantMsg.id && !m.error && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }))

    const model = resolveRunModel(agent)
    const controller = new AbortController()
    controllers.set(agent.id, controller)

    try {
      const client = await createBrowserAnthropic(apiKey.value)
      let buffer = ''
      const stream = client.messages.stream(
        {
          model,
          max_tokens: AGENT_RUN_MAX_TOKENS,
          system: cachedSystem(composeSystemPrompt(agent)),
          messages: history
        },
        { signal: controller.signal }
      )
      stream.on('text', (delta) => {
        buffer += delta
        paint(buffer)
      })
      const message = await stream.finalMessage()
      // A safety refusal is an HTTP 200 with stop_reason 'refusal' (notably on
      // Fable 5), not a thrown error — surface it rather than a blank turn.
      const refused = (message as { stop_reason?: string }).stop_reason === 'refusal'
      paint(buffer || t(refused ? 'agents.run.refused' : 'agents.run.empty'), refused && !buffer)
      setStatus(agent.id, 'idle')

      const usage = usageFromMessage(message as { usage?: unknown })
      if (usage) {
        void recordUsage({ kind: 'agent', mode: mode.value, model, label: body, usage })
      }
    } catch (err) {
      // A user-triggered stop aborts the fetch; keep whatever streamed so far and
      // don't paint an error over it.
      if (controller.signal.aborted) {
        if (!live()?.content) paint(t('agents.run.stopped'))
        setStatus(agent.id, 'idle')
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        paint(t('agents.run.error', { msg }), true)
        setStatus(agent.id, 'error')
      }
    } finally {
      controllers.delete(agent.id)
    }
  }

  /** Cancel the in-flight turn for one agent. */
  function stop(id: string): void {
    controllers.get(id)?.abort()
  }

  /** Wipe an agent's transcript (and cancel any in-flight turn). */
  function reset(id: string): void {
    stop(id)
    setMessages(id, [])
    setStatus(id, 'idle')
  }

  return { messagesFor, statusFor, send, stop, reset, hasKey }
}
