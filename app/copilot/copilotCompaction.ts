// Copilot compaction: fold a conversation's older turns into one model-written summary.
// Part of useCopilot.

import type { Ref, ComputedRef } from 'vue'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import { cachedSystem } from '~/codegen/config'
import { addUsage, zeroUsage } from '~/codegen/usage'
import { recordUsage } from '~/composables/account/useUsage'
import { notify } from '~/utils/notify'
import { buildCopilotSummaryPrompt, buildCopilotSystemPrompt, COPILOT_SUMMARY_MAX_TOKENS, COPILOT_SUMMARY_REQUEST, copilotTuningFor } from '~/copilot/copilotContract'
import { estimateContextTokens, estimateTokens, planCompaction } from '~/copilot/copilotContext'
import { runCopilotAgentLoop, type AnthropicLike } from '~/copilot/copilotAgentLoop'
import { copilotUid, type CopilotMessage, type CopilotSummary } from '~/copilot/copilotTypes'
import { getSession, isSessionRunning, markRunning, markStopped, type CopilotSession } from '~/copilot/copilotSessions'
import type { useAiModel } from '~/composables/ai/useAiModel'
import type { useCredits } from '~/composables/account/useCredits'
import type { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import type { AiMode } from '~/composables/codegen/useApiKey'

// The system prompt is the same on every turn and is most of a fresh conversation's
// prompt, so the context estimate has to include it — but building it is a few KB of
// string concatenation, and the estimate re-runs whenever the transcript changes.
// Measured once, off the static body: the dynamic tail (connections + widgets) is small
// next to it, and this number is only ever used where no measured value exists.
let systemTokensApprox = 0
export function baseSystemTokens(): number {
  if (!systemTokensApprox) systemTokensApprox = estimateTokens(buildCopilotSystemPrompt().length)
  return systemTokensApprox
}

/** What a compaction attempt did. 'aborted' is distinct from 'failed' because the
 *  caller has to honour Stop — see the auto-compact call site in runSend. */
export type CompactOutcome = 'compacted' | 'skipped' | 'failed' | 'aborted'

export interface CompactionContext {
  t: (key: string, named?: Record<string, unknown>) => string
  mode: ComputedRef<AiMode>
  model: ReturnType<typeof useAiModel>['model']
  builder: ReturnType<typeof useBuilderProvider>
  credits: ReturnType<typeof useCredits>
  activeId: Ref<string | null>
  recomputeContext: () => void
  schedulePersist: (session: CopilotSession) => void
  releaseStaleLock: (id: string) => boolean
  needsAuthGate: () => boolean
  buildHistory: (upto: CopilotMessage[]) => Array<{ role: 'user' | 'assistant', content: unknown }>
  sessionContextTokens: (s: CopilotSession) => number
}

export function createCompaction(x: CompactionContext) {
  const { t, mode, model, builder, credits, activeId, recomputeContext, schedulePersist, releaseStaleLock, needsAuthGate, buildHistory, sessionContextTokens } = x

  // ── Compaction ───────────────────────────────────────────────────────────


  /**
   * Fold this conversation's older turns into one model-written summary.
   *
   * The transcript is the request: every send re-transmits all of it, so a thread that
   * ran long is paying for its whole history on every question. This trades the prose
   * of those turns for a briefing that keeps what later turns actually need (see
   * buildCopilotSummaryPrompt) and drops the rest.
   *
   * Costs one AI call, through the SAME transport as a normal turn — browser-direct on
   * a BYOK key, credit-gated proxy on the platform — so it is billed and metered like
   * any other Copilot spend. Takes the session's run lock while it works, which gates
   * the composer and makes Stop cancel it.
   *
   * Never destructive on failure: the transcript is only replaced once a non-empty
   * summary is in hand.
   */
  async function compactSession(session: CopilotSession, opts: { auto?: boolean } = {}): Promise<CompactOutcome> {
    if (!import.meta.client) return 'skipped'
    if (isSessionRunning(session.id) && !releaseStaleLock(session.id)) return 'skipped'
    if (needsAuthGate()) return 'skipped'

    const plan = planCompaction(session.messages.value)
    if (!plan.drop.length) return 'skipped'
    const dropHistory = buildHistory(plan.drop)
    if (!dropHistory.length) return 'skipped'

    // Read off the SESSION, not the on-screen figure: this runs for the session that
    // asked for it, which need not be the one in view.
    const tokensBefore = sessionContextTokens(session)
    const controller = new AbortController()
    session.controller = controller
    markRunning(session.id)
    session.status.value = 'streaming'
    let usage = zeroUsage()
    let text = ''

    try {
      const client = mode.value === 'platform'
        ? createPlatformAnthropic()
        : await builder.createPrivateClient()
      // Always the fast dial: this turn writes prose from material already in front of
      // it. Thinking about it would cost more than the compaction saves.
      const tuning = copilotTuningFor(model.value, 'fast')
      await runCopilotAgentLoop({
        client: client as unknown as AnthropicLike,
        model: model.value,
        maxTokens: COPILOT_SUMMARY_MAX_TOKENS,
        thinking: tuning.thinking,
        outputConfig: tuning.outputConfig,
        system: cachedSystem(buildCopilotSummaryPrompt()),
        messages: [...dropHistory, { role: 'user', content: [{ type: 'text', text: COPILOT_SUMMARY_REQUEST }] }],
        serverTools: [],
        clientTools: [],
        // Unreachable — no tools are offered. Present because the loop requires one.
        executeTool: async () => ({ content: '', isError: true }),
        onEvent: (ev) => {
          if (ev.kind === 'text-delta') text += ev.delta
        },
        onUsage: (u) => { usage = addUsage(usage, u) },
        maxRounds: 1,
        signal: controller.signal
      })

      const summaryText = text.trim()
      // A turn that answered with nothing is a failure, not a no-op: the user pressed
      // Compact and would otherwise watch the thread stay exactly as it was.
      if (!summaryText) throw new Error('The summary came back empty')
      // Re-plan against the transcript as it stands NOW: the summariser call is awaited,
      // and nothing stops a widget build or a remote adopt landing a message underneath
      // it. Replacing a stale `plan.keep` would delete whatever arrived in between.
      const fresh = planCompaction(session.messages.value)
      if (!fresh.drop.length) return 'skipped'

      const summary: CopilotSummary = {
        text: summaryText,
        droppedMessages: fresh.drop.length,
        tokensBefore,
        tokensAfter: 0,
        at: Date.now(),
        auto: opts.auto
      }
      const summaryMsg: CopilotMessage = { id: copilotUid(), role: 'user', createdAt: Date.now(), summary }
      const next = [summaryMsg, ...fresh.keep]
      summary.tokensAfter = baseSystemTokens() + estimateContextTokens(buildHistory(next))
      session.messages.value = next
      // The measurement belonged to the transcript that just went away.
      session.contextTokens.value = 0
      session.contextAt.value = 0
      recomputeContext()
      return 'compacted'
    } catch (err) {
      if (controller.signal.aborted) return 'aborted'
      console.warn('[nexow] copilot could not compact the conversation', err)
      if (!opts.auto) notify({ level: 'error', title: t('copilot.compactFailed') })
      return 'failed'
    } finally {
      session.controller = null
      markStopped(session.id)
      session.status.value = 'ready'
      if (mode.value === 'platform') credits.refresh()
      if (usage.inputTokens + usage.outputTokens > 0) {
        session.usage.value = addUsage(session.usage.value, usage)
        void recordUsage({ kind: 'copilot', mode: mode.value, model: model.value, label: t('copilot.controls.compact'), usage })
      }
      schedulePersist(session)
    }
  }

  /** Compact the conversation on screen (the composer's Compact button). True when the
   *  transcript was actually folded. */
  async function compactContext(): Promise<boolean> {
    if (!import.meta.client) return false
    const id = activeId.value
    const session = id ? getSession(id) : undefined
    if (!session) return false
    return (await compactSession(session)) === 'compacted'
  }

  return { compactSession, compactContext }
}
