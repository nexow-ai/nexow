// Runs an Agent as a live agentic chat — the real tool loop, not a plain completion.
// The transport-agnostic runCopilotAgentLoop drives multi-round tool_use turns in
// both AI modes:
//   - private/BYOK: the browser talks straight to Anthropic with the user's own key.
//   - platform: the same loop through the createPlatformAnthropic adapter pointed at
//     /api/agents/stream (credit-gated per round, kind 'agent').
//
// The tool surface comes from the agent's harness: agentClientTools composes the
// grants into defs (copilot tools reused verbatim — place_order inherits the
// structural order-confirm dialog via CopilotToolDeps), memory_read/memory_write hit
// the persistent agent-memory store, and emit_signal delivers to the inbox/widget
// bus (a cloud agent_signals row in cloud mode, a local broadcast in privacy mode).
//
// Conversation stays in-memory and session-scoped (useState keyed by agent id); each
// completed CLOUD-mode turn additionally records a compact kind='test' agent_runs
// row, best-effort, so the Runs timeline shows Test activity too.

import type { Agent } from '~/agents/contract'
import {
  AGENT_RUN_MAX_TOKENS,
  composeAgentSystemPrompt,
  resolveRunModel,
  type AgentChatMessage,
  type AgentRunEvent
} from '~/agents/runContract'
import { AGENT_DEPLOY_MAX_ROUNDS, noGrants, normalizeToolGrants, type AgentToolsConfig } from '~/agents/deployContract'
import { agentClientTools, agentServerTools, makeAgentExecutor } from '~/agents/agentTools'
import { abortAgentRun, clearAgentRunController, setAgentRunController } from '~/agents/runControllers'
import { runCopilotAgentLoop, type AnthropicLike, type LoopEvent } from '~/copilot/copilotAgentLoop'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import { makeCopilotExecutor } from '~/copilot/copilotTools'
import { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import { useAgentMemory } from '~/composables/agents/useAgentMemory'
import { useApiKey, createBrowserAnthropic } from '~/composables/codegen/useApiKey'
import { cachedSystem } from '~/codegen/config'
import { addUsage, totalTokens, usageForAnswerDisplay, zeroUsage } from '~/codegen/usage'
import {
  AiStreamInterruptedError,
  AiUnavailableError,
  AuthRequiredError,
  InsufficientCreditsError
} from '~/codegen/credits'
import { recordUsage } from '~/composables/account/useUsage'
import { useCredits } from '~/composables/account/useCredits'
import { isCloudMode } from '~/sync/mode'
import type { Database, Json } from '~/types/database.types'

export type AgentRunStatus = 'idle' | 'streaming' | 'error'

/** Cap on a tool result stored in the timeline / test-run record. */
const EVENT_RESULT_MAX_CHARS = 1000

// Per-agent AbortControllers live in ~/agents/runControllers so App Lock can stop
// every run without importing this module (and with it the whole agent runtime).

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.round(Math.random() * 1e9)}`
}

/** The agent's normalized tool config: structured grants when the Tools harness is
 *  on, everything off when it isn't (the harness switch stays meaningful). */
export function agentRunToolsConfig(agent: Agent): AgentToolsConfig {
  const tools = agent.spec.harness.tools
  if (tools?.enabled) return normalizeToolGrants(tools)
  return { ...normalizeToolGrants(undefined), grants: noGrants() }
}

export function useAgentRun() {
  const { t } = useI18n({ useScope: 'global' })
  const { mode, apiKey, hasKey, whenHydrated } = useApiKey()
  const credits = useCredits()
  const toolDeps = useCopilotToolDeps()
  const memory = useAgentMemory()
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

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

  /** Deliver an emit_signal call. Cloud mode inserts the agent_signals row and lets
   *  Realtime fan it out (ONE pipeline — every device including this one hears it);
   *  privacy mode broadcasts locally since nothing may leave the device. */
  async function emitSignal(agentId: string, topic: string, payload: Record<string, unknown>, delivery: 'notify' | 'bus'): Promise<void> {
    if (isCloudMode() && auth.userId.value) {
      const { error } = await supabase.from('agent_signals').insert({
        agent_id: agentId,
        user_id: auth.userId.value,
        topic,
        payload: payload as unknown as Json,
        delivery
      })
      if (error) throw new Error(`Could not deliver the signal: ${error.message}`)
      return
    }
    // Privacy mode: local-only delivery.
    const bus = useWidgetBus()
    if (delivery === 'bus') {
      bus.broadcast(`agent:${agentId}`, { topic, ...payload })
    } else {
      useBotInbox().add({ id: uid(), botId: agentId, source: 'agent', topic, payload, createdAt: Date.now() })
    }
  }

  /** Best-effort compact run record so Test activity shows in the Runs timeline.
   *  Never blocks or fails the chat (the table needs cloud mode + migration 0068). */
  async function persistTestRun(agent: Agent, opts: {
    model: string
    status: 'ok' | 'error'
    startedAt: number
    events: AgentRunEvent[]
    summary: string
    usage: ReturnType<typeof zeroUsage>
    error?: string
  }): Promise<void> {
    if (!isCloudMode() || !auth.userId.value) return
    try {
      await supabase.from('agent_runs').insert({
        agent_id: agent.id,
        user_id: auth.userId.value,
        kind: 'test',
        status: opts.status,
        started_at: new Date(opts.startedAt).toISOString(),
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - opts.startedAt,
        model: opts.model,
        summary: opts.summary.slice(0, 4000),
        events: JSON.parse(JSON.stringify(opts.events)) as Json,
        usage: totalTokens(opts.usage) > 0 ? (opts.usage as unknown as Json) : null,
        error: opts.error ?? null
      })
    } catch {
      // Accounting the test run must never break the chat.
    }
  }

  /**
   * Send a user turn and stream the agent's reply through the tool loop. No-op while
   * already streaming or when the text is blank.
   *
   * TOTAL BY CONTRACT — see runTurn for why. The chat calls this from an event handler
   * with no catch, and the whole turn is bracketed by a 'streaming' status that gates
   * the composer, so a rejection escaping here is a permanently locked panel.
   */
  async function send(agent: Agent, text: string): Promise<void> {
    try {
      await runTurn(agent, text)
    } catch (err) {
      console.error('[nexow] agent turn failed outside its own error handling', err)
    } finally {
      // Last-resort settle. runTurn owns a ~90-line setup block that runs AFTER the
      // status flips to 'streaming' and BEFORE its own try: a throw in there (a spec
      // that won't resolve a model or a tool config) left the agent pinned to
      // 'streaming' forever — an empty bubble, a spinner that never stops, a composer
      // that refuses the next message, and nothing on screen to say why.
      if (statusFor(agent.id) === 'streaming') {
        const list = messagesFor(agent.id)
        const last = list[list.length - 1]
        if (last?.role === 'assistant' && !last.content) {
          setMessages(agent.id, list.map((m) => (
            m.id === last.id ? { ...m, content: t('agents.run.aiUnavailableInline'), error: true } : m
          )))
        }
        setStatus(agent.id, 'error')
      }
    }
  }

  async function runTurn(agent: Agent, text: string): Promise<void> {
    const body = text.trim()
    if (!body || statusFor(agent.id) === 'streaming') return

    // Tolerated, not required: it reads storage, and rejecting here — before the user's
    // message is even appended — meant they tapped send and nothing at all happened.
    try {
      await whenHydrated()
    } catch (err) {
      console.warn('[nexow] agent run key-hydration failed — sending with the loaded settings', err)
    }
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
    const assistantMsg: AgentChatMessage = { id: uid(), role: 'assistant', content: '', events: [] }
    setMessages(agent.id, [...messagesFor(agent.id), userMsg, assistantMsg])
    setStatus(agent.id, 'streaming')

    // Look the live assistant message up each time — the array may be replaced.
    const live = () => messagesFor(agent.id).find((m) => m.id === assistantMsg.id)
    const paint = (content: string, error = false) => {
      const list = messagesFor(agent.id).map((m) =>
        m.id === assistantMsg.id ? { ...m, content, error } : m
      )
      setMessages(agent.id, list)
    }

    // The turn history sent to the model: exclude the empty placeholder and any
    // failed turns (don't feed "Run failed…" back to the model).
    const history = messagesFor(agent.id)
      .filter((m) => m.id !== assistantMsg.id && !m.error && m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }))

    const model = resolveRunModel(agent)
    const cfg = agentRunToolsConfig(agent)
    const memoryOn = !!agent.spec.harness.memory?.enabled
    const controller = new AbortController()
    setAgentRunController(agent.id, controller)

    // ── LoopEvent → timeline sink (mutate live event objects in place; Vue deep
    // reactivity keeps delta painting cheap). ──
    const byKey = new Map<string, string>() // blockKey/toolUseId → event id
    const events = () => live()?.events
    const findEvent = (mapKey: string): AgentRunEvent | undefined => {
      const id = byKey.get(mapKey)
      return id ? events()?.find((e) => e.id === id) : undefined
    }
    const pushEvent = (mapKey: string, ev: AgentRunEvent) => {
      byKey.set(mapKey, ev.id)
      events()?.push(ev)
      return ev
    }
    let textBuffer = ''
    let refused = false

    const onEvent = (ev: LoopEvent) => {
      switch (ev.kind) {
        case 'text-start':
          pushEvent(ev.blockKey, { id: uid(), type: 'text', text: '' })
          break
        case 'text-delta': {
          const e = findEvent(ev.blockKey)
          if (e?.type === 'text') e.text += ev.delta
          textBuffer += ev.delta
          paintText()
          break
        }
        case 'search-start':
          pushEvent(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
          break
        case 'search-result': {
          const e = findEvent(ev.toolUseId) ?? pushEvent(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
          if (e.type === 'search') {
            e.status = ev.error ? 'error' : 'done'
            e.results = ev.results
          }
          break
        }
        case 'tool-start':
          pushEvent(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
          break
        // Create-if-missing: a tool_use block that only materialized in the final
        // message (no streamed block_start) still ran and must show in the timeline.
        case 'tool-run': {
          const e = findEvent(ev.toolUseId) ?? pushEvent(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
          if (e.type === 'tool') e.input = ev.input
          break
        }
        case 'tool-result': {
          const e = findEvent(ev.toolUseId) ?? pushEvent(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
          if (e.type === 'tool') {
            e.status = ev.result.isError ? 'error' : 'done'
            e.result = ev.result.content.slice(0, EVENT_RESULT_MAX_CHARS)
          }
          break
        }
        case 'refusal':
          refused = true
          break
        default:
          break
      }
    }
    // content mirrors the concatenated text so history building and plain renders
    // keep working; the events array carries the step timeline.
    const paintText = () => {
      const msg = live()
      if (msg) msg.content = textBuffer
    }

    let usage = zeroUsage()
    const startedAt = Date.now()

    try {
      const memoryText = memoryOn ? await memory.readMemory(agent.id).catch(() => '') : ''
      await toolDeps.ensureConnectionsLoaded().catch(() => {})

      // Private mode → browser-direct with the user's key; platform mode → the
      // credit-gated agents proxy. Both satisfy the same loop client contract.
      const client = mode.value === 'platform'
        ? createPlatformAnthropic('/api/agents/stream')
        : await createBrowserAnthropic(apiKey.value)

      const executeTool = makeAgentExecutor(cfg, {
        delegate: makeCopilotExecutor(toolDeps.buildDeps()),
        readMemory: () => memory.readMemory(agent.id),
        writeMemory: (m, txt) => memory.writeMemory(agent.id, m, txt),
        emitSignal: (topic, payload, delivery) => emitSignal(agent.id, topic, payload, delivery)
      })

      await runCopilotAgentLoop({
        client: client as unknown as AnthropicLike,
        model,
        maxTokens: AGENT_RUN_MAX_TOKENS,
        system: cachedSystem(composeAgentSystemPrompt(agent, { interactive: true, memoryText, cfg })),
        messages: history,
        serverTools: agentServerTools(cfg),
        clientTools: agentClientTools(cfg, { interactive: true, memory: memoryOn }),
        executeTool,
        onEvent,
        onUsage: (u) => { usage = addUsage(usage, u) },
        maxRounds: AGENT_DEPLOY_MAX_ROUNDS,
        signal: controller.signal
      })

      if (refused) paint(textBuffer || t('agents.run.refused'), !textBuffer)
      else if (!textBuffer) paint(t('agents.run.empty'))
      setStatus(agent.id, 'idle')
      // Platform mode just settled the turn's credits server-side — sync the balance.
      if (mode.value === 'platform') credits.refresh()
      if (totalTokens(usage) > 0) {
        void recordUsage({ kind: 'agent', mode: mode.value, model, label: body, usage })
      }
      void persistTestRun(agent, {
        model,
        status: 'ok',
        startedAt,
        events: live()?.events ?? [],
        summary: textBuffer,
        usage
      })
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
      } else if (err instanceof AuthRequiredError) {
        paint(t('agents.run.needAuthInline'), true)
        setStatus(agent.id, 'error')
      } else if (err instanceof AiUnavailableError || err instanceof AiStreamInterruptedError) {
        // The provider is down / rate-limiting, or the stream died before the answer
        // began. Nothing was charged and there is nothing for the user to fix — say
        // that, rather than painting a raw 'ai_unavailable' / 'ai_stream_interrupted'.
        paint(t('agents.run.aiUnavailableInline'), true)
        setStatus(agent.id, 'error')
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        paint(t('agents.run.error', { msg }), true)
        setStatus(agent.id, 'error')
        void persistTestRun(agent, {
          model,
          status: 'error',
          startedAt,
          events: live()?.events ?? [],
          summary: textBuffer,
          usage,
          error: msg
        })
      }
      if (totalTokens(usage) > 0) {
        void recordUsage({ kind: 'agent', mode: mode.value, model, label: body, usage })
      }
    } finally {
      const msg = live()
      const stamped = usageForAnswerDisplay(totalTokens(usage) > 0 ? usage : null, textBuffer)
      if (msg && stamped) msg.usage = stamped
      clearAgentRunController(agent.id)
    }
  }

  /** Cancel the in-flight turn for one agent. */
  function stop(id: string): void {
    abortAgentRun(id)
  }

  /** Wipe an agent's transcript (and cancel any in-flight turn). */
  function reset(id: string): void {
    stop(id)
    setMessages(id, [])
    setStatus(id, 'idle')
  }

  return { messagesFor, statusFor, send, stop, reset, hasKey, mode }
}
