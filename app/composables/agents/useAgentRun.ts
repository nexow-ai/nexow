// Runs an Agent as a live chat — the thing that makes the builder "workable" now,
// before the deferred Cloudflare Worker runtime. Two transports, mirroring codegen:
//   - private/BYOK: the browser talks straight to Anthropic with the user's own key
//     (createBrowserAnthropic), so nothing leaves the device.
//   - platform: POST /api/agents/run, which spends the operator's key and meters the
//     turn against the user's credits (server-gated). Lets a signed-in user with no
//     BYOK key run agents on their plan/credits, like every other platform AI path.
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
import { USAGE_MARKER, splitUsageTrailer, totalTokens, usageFromMessage, type TokenUsage } from '~/codegen/usage'
import { InsufficientCreditsError } from '~/codegen/credits'
import { recordUsage } from '~/composables/account/useUsage'
import { useCredits } from '~/composables/account/useCredits'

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
  const { t } = useI18n({ useScope: 'global' })
  const { mode, apiKey, hasKey, whenHydrated } = useApiKey()
  const credits = useCredits()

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
    // Private/BYOK needs the user's own key; platform mode spends credits (server-gated),
    // so a keyless signed-in user can still run agents on their plan.
    if (mode.value === 'private' && !hasKey.value) {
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
    const system = composeSystemPrompt(agent)
    const controller = new AbortController()
    controllers.set(agent.id, controller)

    try {
      const usage = mode.value === 'platform'
        ? await runPlatform({ model, system, history, paint }, controller.signal)
        : await runPrivate({ model, system, history, apiKey: apiKey.value, paint }, controller.signal)
      setStatus(agent.id, 'idle')
      // Platform mode just settled the turn's credits server-side — sync the balance.
      if (mode.value === 'platform') credits.refresh()
      if (usage && totalTokens(usage) > 0) {
        void recordUsage({ kind: 'agent', mode: mode.value, model, label: body, usage })
      }
    } catch (err) {
      // A user-triggered stop aborts the fetch; keep whatever streamed so far and
      // don't paint an error over it.
      if (controller.signal.aborted) {
        if (!live()?.content) paint(t('agents.run.stopped'))
        setStatus(agent.id, 'idle')
      } else if (err instanceof InsufficientCreditsError) {
        // Platform mode, out of credits: point to the top-up / upgrade / BYOK path.
        paint(t('agents.run.needCreditsInline'), true)
        setStatus(agent.id, 'error')
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        paint(t('agents.run.error', { msg }), true)
        setStatus(agent.id, 'error')
      }
    } finally {
      controllers.delete(agent.id)
    }
  }

  /** Private/BYOK: stream straight from the browser with the user's own key. Returns the
   *  turn's token usage (for the accounting event), or null when none was reported. */
  async function runPrivate(
    opts: { model: string; system: string; history: { role: string; content: string }[]; apiKey: string; paint: (c: string, e?: boolean) => void },
    signal: AbortSignal
  ): Promise<TokenUsage | null> {
    const client = await createBrowserAnthropic(opts.apiKey)
    let buffer = ''
    const stream = client.messages.stream(
      {
        model: opts.model,
        max_tokens: AGENT_RUN_MAX_TOKENS,
        system: cachedSystem(opts.system),
        messages: opts.history as { role: 'user' | 'assistant'; content: string }[]
      },
      { signal }
    )
    stream.on('text', (delta) => {
      buffer += delta
      opts.paint(buffer)
    })
    const message = await stream.finalMessage()
    // A safety refusal is an HTTP 200 with stop_reason 'refusal' (notably on Fable 5),
    // not a thrown error — surface it rather than a blank turn.
    const refused = (message as { stop_reason?: string }).stop_reason === 'refusal'
    opts.paint(buffer || t(refused ? 'agents.run.refused' : 'agents.run.empty'), refused && !buffer)
    return usageFromMessage(message as { usage?: unknown })
  }

  /** Platform: POST to the credit-gated proxy, stream plain text + a usage trailer. Throws
   *  InsufficientCreditsError on 402 so the caller can surface the top-up prompt. */
  async function runPlatform(
    opts: { model: string; system: string; history: { role: string; content: string }[]; paint: (c: string, e?: boolean) => void },
    signal: AbortSignal
  ): Promise<TokenUsage | null> {
    const res = await fetch('/api/agents/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: opts.model, system: opts.system, messages: opts.history }),
      signal
    })
    if (!res.ok || !res.body) {
      if (res.status === 402) {
        const payload = await res.json().catch(() => ({}) as Record<string, unknown>)
        const data = payload as { data?: { balance?: number }; balance?: number }
        credits.refresh()
        throw new InsufficientCreditsError(Number(data?.data?.balance ?? data?.balance ?? 0))
      }
      const text = await res.text().catch(() => '')
      throw new Error(text || `Run failed (${res.status})`)
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const visible = () => {
      const i = buffer.indexOf(USAGE_MARKER)
      return i >= 0 ? buffer.slice(0, i) : buffer
    }
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      opts.paint(visible())
    }
    buffer += decoder.decode()
    const { text, usage } = splitUsageTrailer(buffer)
    opts.paint(text || t('agents.run.empty'))
    return usage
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

  return { messagesFor, statusFor, send, stop, reset, hasKey, mode }
}
