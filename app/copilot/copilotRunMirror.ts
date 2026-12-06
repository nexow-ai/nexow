// Durable runs, mirrored: in platform mode a turn executes on the server as a
// `copilot_runs` row. This tab paints a run's checkpoint while it runs (another device
// sent it, or this tab's own stream dropped), adopts the finished doc when it settles,
// and puts a parked confirmation in front of the user. Part of useCopilot.

import type { ComputedRef } from 'vue'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { usageForAnswerDisplay, zeroUsage } from '~/codegen/usage'
import { assistantText, type CopilotEvent, type CopilotMessage } from '~/copilot/copilotTypes'
import { getConversation } from '~/copilot/copilotDb'
import { allSessions, ensureSession, getSession, markRunning, markStopped, type CopilotSession } from '~/copilot/copilotSessions'
import { settleOpenSteps } from '~/copilot/copilotEvents'
import { isActiveRunStatus } from '~/copilot/copilotRun'
import { confirmCopilotRun } from '~/copilot/copilotRunClient'
import type { MirroredCopilotRun, useCopilotRunsReady, useCopilotRunState } from '~/composables/copilot/useCopilotRuns'
import type { useCopilotBrowserCalls } from '~/composables/copilot/useCopilotBrowserCalls'
import type { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import type { AiMode } from '~/composables/codegen/useApiKey'
import { decorateStaleRun } from './copilotPersistence'

// Trade confirmations this tab already put in front of the user (by tool use id) —
// the run row keeps re-reporting a pending ask until it is answered.
const confirmsAsked = new Set<string>()
// Consecutive mirror refreshes in which a session's remote run was absent. One miss
// is normal right after a detach (the row is there, the refresh just hasn't landed);
// two in a row means the run really is gone.
const remoteMisses = new Map<string, number>()

export interface RunMirrorContext {
  t: (key: string, named?: Record<string, unknown>) => string
  toolDeps: ReturnType<typeof useCopilotToolDeps>
  browserCalls: ReturnType<typeof useCopilotBrowserCalls>
  runsState: ReturnType<typeof useCopilotRunState>
  runsReady: ReturnType<typeof useCopilotRunsReady>
  mode: ComputedRef<AiMode>
  recomputeContext: () => void
  schedulePersist: (session: CopilotSession) => void
  persistSession: (session: CopilotSession) => Promise<void>
}

export function createRunMirror(x: RunMirrorContext) {
  const { t, toolDeps, browserCalls, runsState, runsReady, mode, recomputeContext, schedulePersist, persistSession } = x

  /** The assistant turn a run belongs to, in a loaded session. */
  function turnOf(s: CopilotSession, turnId: string): CopilotMessage | undefined {
    return s.messages.value.find((m) => m.id === turnId && m.role === 'assistant')
  }

  /** Follow a run in this session: lock the composer and paint its checkpoint. */
  function mirrorRun(s: CopilotSession, run: MirroredCopilotRun): void {
    const turn = turnOf(s, run.turnId)
    if (!turn) return
    s.remoteRunId = run.id
    remoteMisses.delete(s.id)
    markRunning(s.id)
    s.status.value = 'streaming'
    turn.runId = run.id
    if (turn.status !== 'running') turn.status = 'running'
    if (run.progress) {
      turn.events = JSON.parse(JSON.stringify(run.progress.events)) as CopilotEvent[]
      if (run.progress.contextTokens && !s.contextTokens.value) {
        s.contextTokens.value = run.progress.contextTokens
        s.contextAt.value = Math.max(0, s.messages.value.findIndex((m) => m.id === run.turnId))
        recomputeContext()
      }
    }
  }

  /** Stop following a run: release the lock; the doc (if settled) is adopted. */
  function unmirrorRun(s: CopilotSession, status: 'ready' | 'error'): void {
    s.remoteRunId = null
    remoteMisses.delete(s.id)
    markStopped(s.id)
    s.status.value = status
  }

  /**
   * Replace a mirrored session's transcript with the stored conversation once the
   * stored copy carries the SETTLED turn. Called when the run reports done/error and
   * when the doc itself changes; whichever lands second finds the work already done.
   */
  async function adoptSettledTurn(s: CopilotSession, run?: MirroredCopilotRun): Promise<boolean> {
    if (s.controller) return false
    const c = await getConversation(s.id).catch(() => undefined)
    const running = s.messages.value.find((m) => m.role === 'assistant' && m.status === 'running')
    const last = c ? [...c.messages].reverse().find((m) => m.role === 'assistant') : undefined
    // Only adopt a copy that has moved past what we are showing: a stale doc (the
    // send-time stub) must not overwrite a live checkpoint with an empty bubble.
    const docSettled = !!c && !(running && (!last || last.id !== running.id || last.status === 'running'))
    if (docSettled) {
      unmirrorRun(s, last?.status === 'error' ? 'error' : 'ready')
      ensureSession(s.id, { messages: c!.messages, usage: c!.usage ?? zeroUsage(), reasoningLevel: c!.reasoningLevel })
      recomputeContext()
      return true
    }
    // The row says the run settled but the doc still shows the stub — the server's
    // write lost to a stale client write (a journal replayed after the sending tab
    // died). The row's final checkpoint IS the settled turn: take it from there and
    // repair the doc.
    if (run && !isActiveRunStatus(run.status) && run.progress && running && running.id === run.turnId) {
      running.events = settleOpenSteps(JSON.parse(JSON.stringify(run.progress.events)) as CopilotEvent[])
      running.status = run.status === 'error' ? 'error' : 'done'
      running.runId = run.id
      if (run.progress.usage) running.usage = usageForAnswerDisplay(run.progress.usage, assistantText(running))
      unmirrorRun(s, run.status === 'error' ? 'error' : 'ready')
      schedulePersist(s)
      return true
    }
    return false
  }

  /**
   * A conversation loaded from storage whose last assistant turn is still 'running'
   * is one of two things: a turn executing on the server right now (follow it), or
   * one whose tab died with it (settle it as interrupted, retryable). The run
   * mirror decides which — and until it has answered once, neither is assumed: a
   * reload used to declare every live turn dead here, and overwrite the row with
   * that verdict while the server was still writing the real answer.
   */
  function reconcileTail(s: CopilotSession): void {
    const last = s.messages.value[s.messages.value.length - 1]
    if (!last || last.role !== 'assistant' || last.status !== 'running') return
    if (s.controller) return
    const run = runsState.value[s.id]
    if (run && run.turnId === last.id) {
      if (isActiveRunStatus(run.status)) {
        mirrorRun(s, run)
        return
      }
      // Settled on the server: the doc has (or is about to have) the real answer.
      void adoptSettledTurn(s, run).then((adopted) => {
        if (!adopted) decorateAsInterrupted(s)
      })
      return
    }
    // No run known for it. In platform mode wait for the mirror's first answer; a
    // BYOK turn ran in a browser that is gone, and nothing will finish it.
    if (mode.value === 'platform' && !runsReady.value) return
    if (s.remoteRunId) return
    decorateAsInterrupted(s)
  }

  function decorateAsInterrupted(s: CopilotSession): void {
    if (s.controller || s.remoteRunId) return
    const decorated = decorateStaleRun(s.messages.value)
    if (!decorated) return
    s.messages.value = decorated
    s.status.value = 'error'
    void persistSession(s)
  }

  /** Put a parked confirmation (a trade, or a Nexow message a phone's Kwami is about
   *  to send) in front of the user, once per ask, on whichever device is awake; the
   *  first answer wins server-side. */
  function offerConfirm(run: MirroredCopilotRun): void {
    const ask = run.pendingConfirm
    if (!ask || ask.decision || confirmsAsked.has(ask.toolUseId)) return
    confirmsAsked.add(ask.toolUseId)
    const req = ask.request
    const decision = req.kind === 'message'
      ? useOrderConfirm().requestOrderConfirm({
          kind: 'copilotAction',
          title: req.group ? t('copilot.confirm.sendGroupMessage', { group: req.to }) : t('copilot.confirm.sendMessage', { person: req.to }),
          detail: req.text,
          origin: 'copilot',
          voiceConfirmable: true
        })
      : toolDeps.buildDeps().requestOrderConfirm(req)
    void decision
      .then((ok) => confirmCopilotRun(run.id, ask.toolUseId, ok))
      .catch(() => confirmCopilotRun(run.id, ask.toolUseId, false))
  }

  function applyMirroredRuns(runs: Record<string, MirroredCopilotRun>): void {
    for (const run of Object.values(runs)) {
      offerConfirm(run)
      // Browser calls this tab owes a run whose stream dropped (or the mirror won).
      if (isActiveRunStatus(run.status)) browserCalls.scanRun(run)
      const s = getSession(run.conversationId)
      if (!s) continue
      if (isActiveRunStatus(run.status)) {
        // This tab's own attached stream paints it; the mirror only fills in when the
        // stream is gone (the session then has no controller but a remoteRunId).
        if (s.controller) continue
        if (!turnOf(s, run.turnId)) {
          // Another device sent a turn this tab has not seen yet: pick the stub up
          // from the doc, then follow it.
          void getConversation(s.id)
            .then((c) => {
              if (!c || s.controller) return
              ensureSession(s.id, { messages: c.messages, usage: c.usage ?? zeroUsage(), reasoningLevel: c.reasoningLevel })
              const now = runsState.value[s.id]
              if (now && isActiveRunStatus(now.status)) mirrorRun(s, now)
            })
            .catch(() => {})
          continue
        }
        mirrorRun(s, run)
      } else if (s.remoteRunId === run.id || (!s.controller && turnOf(s, run.turnId)?.status === 'running')) {
        void adoptSettledTurn(s, run).then((adopted) => {
          if (adopted) return
          // Settled without a settled doc (a deleted conversation, a write that
          // failed): don't leave a spinner — show it as interrupted and retryable.
          if (turnOf(s, run.turnId)?.status === 'running') {
            unmirrorRun(s, 'error')
            decorateAsInterrupted(s)
          } else unmirrorRun(s, run.status === 'error' ? 'error' : 'ready')
        })
      }
    }
    // Sessions following a run the mirror no longer reports: gone from the table
    // (retention, a wipe) or never there. Two consecutive misses before acting —
    // the first refresh after a detach can legitimately predate the row's update.
    for (const s of allSessions()) {
      if (s.controller || !s.remoteRunId) continue
      if (runs[s.id] && isActiveRunStatus(runs[s.id]!.status)) continue
      if (runs[s.id]) continue // settled: handled above
      const misses = (remoteMisses.get(s.id) ?? 0) + 1
      remoteMisses.set(s.id, misses)
      if (misses < 2) continue
      void adoptSettledTurn(s).then((adopted) => {
        if (adopted) return
        unmirrorRun(s, 'error')
        decorateAsInterrupted(s)
      })
    }
    // Storage-loaded tails that were waiting for the mirror's first answer.
    if (runsReady.value) {
      for (const s of allSessions()) {
        if (!s.controller && !s.remoteRunId) reconcileTail(s)
      }
    }
  }

  return { adoptSettledTurn, reconcileTail, applyMirroredRuns }
}
