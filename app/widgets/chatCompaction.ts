// Widget chat context accounting and compaction. Every turn re-sends the whole thread, so
// a long build conversation pays for its own history on each question — on top of the
// ~32k of capability cards and the entire current module that ride along regardless.
// Part of useWidgetChat.

import { computed, ref, watch } from 'vue'
import { notify } from '~/utils/notify'
import { totalTokens } from '~/codegen/usage'
import { WIDGET_CHAT_SYSTEM } from '~/codegen/widgetPrompt'
import { replyWithOptions } from '~/codegen/widgetChatHelpers'
import { contextFillRatio, estimateContextTokens, estimateTokens, planCompaction } from '~/codegen/aiContext'
import { widgetContextLimit } from '~/codegen/config'
import { summarizeWidgetChat } from '~/composables/codegen/useAnthropicStream'
import { recordUsage } from '~/composables/account/useUsage'
import type { WidgetChatMessage } from '~/widgets/db'
import type { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import type { useApiKey } from '~/composables/codegen/useApiKey'
import type { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { uid, translate } from './chatHelpers'

/** Ceiling on the transcript handed to the summariser, in chars — matched to the
 *  route's own cap (FIELD_CAPS.code). A thread long enough to exceed it keeps its most
 *  recent half: the tail is what the summary most needs to be accurate about. */
const SUMMARY_TRANSCRIPT_CHARS = 200_000

/** What a compaction attempt did. 'aborted' is distinct from 'failed' because the
 *  caller has to honour Stop — see the auto-fold call site in runTurn. */
export type CompactOutcome = 'compacted' | 'skipped' | 'failed' | 'aborted'

export interface ChatCompactionContext {
  widgetId: () => string
  chatMessages: ReturnType<typeof useWidgetGeneration>['chatMessages']
  generating: ReturnType<typeof useWidgetGeneration>['generating']
  builds: ReturnType<typeof useWidgetBuildState>
  aiModel: ReturnType<typeof useApiKey>['model']
  aiMode: ReturnType<typeof useApiKey>['mode']
  persist: (opts?: { replace?: boolean }) => void
}

export function createChatCompaction(x: ChatCompactionContext) {
  const { widgetId, chatMessages, generating, builds, aiModel, aiMode, persist } = x

  /** How a stored message goes onto the wire. A compaction summary IS the history it
   *  replaced, so it is tagged rather than sent as something the user asked for. */
  function asPriorTurn(m: WidgetChatMessage): { role: 'user' | 'assistant', content: string } {
    return m.summary
      ? { role: 'user', content: `<conversation_summary>\n${m.content}\n</conversation_summary>` }
      : { role: m.role, content: replyWithOptions(m) }
  }

  /**
   * What the next request will occupy, in tokens.
   *
   * Anchored on the last turn that recorded its own prompt size (`promptTokens`), plus
   * an estimate of everything since — including that turn's own reply, which was not in
   * its prompt but will be in the next one.
   *
   * Anchoring rather than estimating from scratch is not an optimisation, it is the only
   * option: the leading context block is ~85% of a turn and is assembled from async
   * venue briefs, so there is nothing to measure between sends. Until a thread has sent
   * one turn under this build (a conversation restored from storage that predates it),
   * the figure is the thread plus the system prompt and therefore reads low.
   */
  function threadContextTokens(): number {
    const msgs = chatMessages.value
    for (let i = msgs.length - 1; i >= 0; i--) {
      const anchored = msgs[i]!.promptTokens ?? 0
      if (anchored > 0) {
        return anchored + estimateContextTokens(msgs.slice(i).map(asPriorTurn))
      }
    }
    return estimateTokens(WIDGET_CHAT_SYSTEM.length) + estimateContextTokens(msgs.map(asPriorTurn))
  }

  function threadContextRatio(): number {
    return contextFillRatio(threadContextTokens(), widgetContextLimit(aiModel.value))
  }

  // A ref driven by a watcher, NOT a computed: patch() replaces the whole array on every
  // streamed chunk, so a computed reading the serialised thread would re-stringify the
  // conversation hundreds of times a turn. What moves the number is a turn being added
  // or settling.
  const contextTokens = ref(0)
  const contextLimit = computed(() => widgetContextLimit(aiModel.value))
  const contextRatio = computed(() => contextFillRatio(contextTokens.value, contextLimit.value))
  function recomputeContext(): void {
    contextTokens.value = threadContextTokens()
  }
  watch(
    () => [chatMessages.value.length, generating.value] as const,
    () => recomputeContext(),
    { immediate: true }
  )


  /** True while a fold is in flight — the composer is gated on it like a build. */
  const compacting = ref(false)
  let compactController: AbortController | null = null

  /**
   * Fold this conversation's older turns into one model-written summary.
   *
   * The widget's CODE is never at risk here: it lives in versions and is re-sent in full
   * on every turn regardless, so what compaction trades away is the prose around it —
   * which is exactly what the summary is written to preserve (see WIDGET_SUMMARY_SYSTEM).
   *
   * Persisted with `replace: true` — a fold REMOVES messages, and an ordinary merging
   * persist would leave the dropped turns alive as per-message docs for the reconcile to
   * bring straight back.
   */
  async function compactThread(opts: { auto?: boolean } = {}): Promise<CompactOutcome> {
    if (!import.meta.client) return 'skipped'
    if (compacting.value || generating.value || builds.value[widgetId()]) return 'skipped'

    const plan = planCompaction(chatMessages.value.filter((m) => !m.pending && m.content))
    if (!plan.drop.length) return 'skipped'

    const transcript = plan.drop
      .map((m) => `${m.role === 'user' ? 'User' : 'Builder'}: ${m.content}`)
      .join('\n\n')
      .slice(-SUMMARY_TRANSCRIPT_CHARS)
    if (!transcript.trim()) return 'skipped'

    const tokensBefore = threadContextTokens()
    const controller = new AbortController()
    compactController = controller
    compacting.value = true
    try {
      const { summary, usage } = await summarizeWidgetChat({
        transcript,
        model: aiModel.value,
        signal: controller.signal,
        widgetId: widgetId()
      })
      // A fold that produced nothing must not replace the conversation with nothing.
      if (!summary) throw new Error('The summary came back empty')

      // Re-plan against the thread as it stands NOW: the summariser call is awaited, and
      // a reconcile or another device's turn can land underneath it. Replacing a stale
      // `plan.keep` would delete whatever arrived in between.
      const fresh = planCompaction(chatMessages.value.filter((m) => !m.pending && m.content))
      if (!fresh.drop.length) return 'skipped'

      const at = Date.now()
      const summaryMsg: WidgetChatMessage = {
        id: uid(),
        role: 'user',
        content: summary,
        at,
        summary: {
          droppedMessages: fresh.drop.length,
          tokensBefore,
          tokensAfter: 0,
          at,
          ...(opts.auto ? { auto: true } : {})
        }
      }
      const next = [summaryMsg, ...fresh.keep]
      summaryMsg.summary!.tokensAfter =
        estimateTokens(WIDGET_CHAT_SYSTEM.length) + estimateContextTokens(next.map(asPriorTurn))
      chatMessages.value = next
      persist({ replace: true })
      recomputeContext()
      if (usage && totalTokens(usage) > 0) {
        void recordUsage({ kind: 'widget', mode: aiMode.value, model: aiModel.value, widgetId: widgetId(), label: 'compact chat', usage })
      }
      return 'compacted'
    } catch (err) {
      if (controller.signal.aborted) return 'aborted'
      console.warn('[nexow] widget chat could not compact the conversation', err)
      if (!opts.auto) {
        notify({
          level: 'error',
          source: 'widgets',
          title: translate('widget.chat.compactFailed', 'Couldn’t compact this conversation')
        })
      }
      return 'failed'
    } finally {
      compacting.value = false
      compactController = null
    }
  }

  /** Fold the conversation on request (the composer's Compact button). */
  async function compactContext(): Promise<boolean> {
    return (await compactThread()) === 'compacted'
  }

  /** Stop a fold in flight (Stop reaches it like a turn). */
  function abortCompaction(): void {
    compactController?.abort()
  }

  return { asPriorTurn, threadContextRatio, contextTokens, contextLimit, contextRatio, recomputeContext, compacting, compactThread, compactContext, abortCompaction }
}
