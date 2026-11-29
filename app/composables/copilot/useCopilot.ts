// Copilot — a real, agentic AI assistant that runs entirely in the browser with the
// user's own Anthropic key (private/BYOK, like the Agents test chat). It streams its
// reasoning, searches the web (Anthropic's native web_search server tool), and calls
// the app's REAL capabilities — connections, widgets, trading — via a tool loop.
//
// Every step it takes is recorded on the assistant turn as an ordered timeline of
// CopilotEvents (reasoning, each search, each tool/connection/action, the answer),
// which the UI renders as a GitHub-thread-style terminal. Conversations persist to
// IndexedDB so the History tab can reopen them.
//
// This is the conversation store; the transport is the pure runCopilotAgentLoop and
// the tool surface is copilotTools — both DOM-free and unit-tested. State is shared
// module-wide via useState so the header button, the widget context menu
// ("Send image/data to Copilot") and the panel all drive one conversation.

import { getCurrentInstance } from 'vue'
import { getWidgetState } from '~/widgets/db'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import { beginLayoutCheckpoint, drainVoiceActions, endLayoutCheckpoint, useCopilotAppDeps } from '~/composables/copilot/useCopilotAppDeps'
import { abortAllBrowserCalls, abortRunBrowserCalls, useCopilotBrowserCalls } from '~/composables/copilot/useCopilotBrowserCalls'
import { onAppLocked } from '~/composables/account/useAppLock'
import { formatAppState } from '~/copilot/appStateSummary'
import { originId } from '~/sync/outbox'
import { useApiKey, createBrowserAnthropic } from '~/composables/codegen/useApiKey'
import { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import { generateTitle } from '~/composables/codegen/useAnthropicStream'
import { ensurePlatformAiWhenSignedIn } from '~/composables/codegen/useAiProviderPrompt'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import { cachedSystem } from '~/codegen/config'
import { addUsage, usageForAnswerDisplay, zeroUsage, type TokenUsage } from '~/codegen/usage'
import {
  AiStreamInterruptedError,
  AiUnavailableError,
  AuthRequiredError,
  InsufficientCreditsError,
  isProviderOutOfFunds
} from '~/codegen/credits'
import { recordUsage } from '~/composables/account/useUsage'
import { useCredits } from '~/composables/account/useCredits'
import { notify } from '~/utils/notify'
import {
  buildCopilotSummaryPrompt,
  buildCopilotSystemPrompt,
  COPILOT_MAX_ROUNDS,
  COPILOT_PHONE_MAX_ROUNDS,
  COPILOT_MAX_TOKENS,
  COPILOT_SUMMARY_MAX_TOKENS,
  COPILOT_SUMMARY_REQUEST,
  copilotContextLimit,
  copilotTuningFor,
  buildCrewLanePrompt,
  CREW_LANE_MAX_TOKENS,
  CREW_MODEL,
  CREW_TUNING,
  DEFAULT_COPILOT_MODEL,
  isCopilotModel,
  withSpokenTurn,
  type CopilotModelId,
  type CopilotReasoningLevel
} from '~/copilot/copilotContract'
import {
  contextFillRatio,
  COPILOT_COMPACT_AUTO,
  estimateContextTokens,
  estimateTokens,
  planCompaction
} from '~/copilot/copilotContext'
import { buildCopilotHistory } from '~/copilot/copilotHistory'
import { runCopilotAgentLoop, type AnthropicLike, type ToolExecutor } from '~/copilot/copilotAgentLoop'
import {
  COPILOT_SERVER_TOOLS,
  copilotClientTools,
  copilotCrewTool,
  crewLaneClientTools,
  makeCopilotExecutor,
  RUN_AGENTS_TOOL
} from '~/copilot/copilotTools'
import { runCopilotCrew } from '~/copilot/copilotCrew'
import { registerLaneStops, stopLocalLane } from '~/crew/crewStops'
import {
  assistantText,
  copilotUid,
  type CopilotAttachment,
  type CopilotConversation,
  type CopilotEvent,
  type CopilotMessage,
  type CopilotPart,
  type CopilotStatus,
  type CopilotSummary
} from '~/copilot/copilotTypes'
import { listConversations, getConversation, saveConversation, deleteConversation } from '~/copilot/copilotDb'
import { closeTab, isTabIdList, sanitizeTabIds, withTab } from '~/copilot/copilotTabs'
import {
  allSessions,
  ensureSession,
  getSession,
  dropSessionIfIdle,
  isSessionRunning,
  runningIds,
  markRunning,
  markStopped,
  resetSessions,
  type CopilotSession
} from '~/copilot/copilotSessions'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { registerCollectionApplier } from '~/sync/replicator'
import { isCloudMode } from '~/sync/mode'
import { compactCrewEvents, createCopilotEventRecorder, crewUsageOf, settleOpenSteps } from '~/copilot/copilotEvents'
import { isActiveRunStatus, type CopilotRunErrorCode } from '~/copilot/copilotRun'
import { cancelCopilotRun, confirmCopilotRun, startCopilotRun, stopCopilotRunLane, type CopilotRunRequest } from '~/copilot/copilotRunClient'
import { onCopilotRunsChange, useCopilotRuns, useCopilotRunState, useCopilotRunsReady, type MirroredCopilotRun } from '~/composables/copilot/useCopilotRuns'
import { useDashboards } from '~/composables/widgets/useDashboards'

// Re-export the shared types so existing imports (`~/composables/copilot/useCopilot`)
// keep working.
export type { CopilotAttachment, CopilotPart, CopilotMessage, CopilotEvent, CopilotStatus }

// Debounced-persist timers keyed by conversation id, kept out of reactive state.
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()
let hydrated = false
// One remote-applier registration per tab (the replicator keeps one per collection).
let remoteApplierRegistered = false
// One durable-run mirror listener per tab (see applyMirroredRuns).
let runsListenerRegistered = false
// Trade confirmations this tab already put in front of the user (by tool use id) —
// the run row keeps re-reporting a pending ask until it is answered.
const confirmsAsked = new Set<string>()
/** Browser calls end with an app lock (registered once per app). */
let lockHookRegistered = false
// Consecutive mirror refreshes in which a session's remote run was absent. One miss
// is normal right after a detach (the row is there, the refresh just hasn't landed);
// two in a row means the run really is gone.
const remoteMisses = new Map<string, number>()

/** Allow Copilot history to reload after an account switch. */
export function resetCopilotHydration(): void {
  hydrated = false
}

/** Turn a widget/group title into a safe file base name. */
function slug(title: string | undefined, fallback: string): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || fallback
}

// The system prompt is the same on every turn and is most of a fresh conversation's
// prompt, so the context estimate has to include it — but building it is a few KB of
// string concatenation, and the estimate re-runs whenever the transcript changes.
// Measured once, off the static body: the dynamic tail (connections + widgets) is small
// next to it, and this number is only ever used where no measured value exists.
let systemTokensApprox = 0
function baseSystemTokens(): number {
  if (!systemTokensApprox) systemTokensApprox = estimateTokens(buildCopilotSystemPrompt().length)
  return systemTokensApprox
}

// How long send() will wait on its AI-mode pre-flight before going without it. See the
// call site: the pre-flight is tolerated, not required, and it can HANG rather than
// fail, which no catch can see.
const PREFLIGHT_TIMEOUT_MS = 4000

/**
 * `p`, but settled either way within `ms`.
 *
 * A rejection still reaches the caller; a timeout resolves, because "it didn't answer
 * in time" is not an error anyone can act on — it just means stop waiting. Used to put
 * a ceiling on awaits whose underlying promise has no timeout of its own.
 */
function withDeadline(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    p.then(() => resolve(), reject).finally(() => clearTimeout(timer))
  })
}

/** How a turn is sent. Typed turns pass nothing; a turn spoken to Kwami passes all of it. */
export interface CopilotSendOptions {
  /** Stamped on the user message (a mic badge on its bubble). */
  via?: 'voice'
  /** Model for this turn only (Kwami's quick replies); ignored when not a Copilot model. */
  model?: CopilotModelId
  reasoningLevel?: CopilotReasoningLevel
  /** Answer for the ear: adds the spoken-turn addendum with this persona. */
  spoken?: { persona: string }
  /** Send into THIS conversation, whichever one is on screen. Kwami owns its thread:
   *  a user who opens History mid-conversation must not redirect what they say next. */
  conversationId?: string
  /** Take the composer's staged attachments with this turn (default true). A spoken
   *  turn passes false — it must never carry off what the user staged by hand. */
  takePending?: boolean
  /** Reports the bubble this turn bound to, the moment it exists — the voice layer
   *  follows exactly that answer instead of guessing "the latest one". */
  onBound?: (b: { conversationId: string, assistantId: string }) => void
}

export function useCopilot() {
  // Instance-safe translator: this composable is also invoked OUTSIDE component
  // setup — rehydrateWorkspace() calls it during the reload-free account-switch /
  // add-account boot, from an async continuation with no current instance, where
  // vue-i18n's useI18n() throws "Must be called at the top of a `setup` function"
  // (that error, surfaced verbatim on the boot screen, was the add-account crash).
  // The app has no component-local messages, so the global scope is identical.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { copilotOpen, copilotTab } = useCopilotPanel()
  const { apiKey, hasKey, mode, whenHydrated } = useApiKey()
  const builder = useBuilderProvider()
  const auth = useAuth()
  const credits = useCredits()
  const capture = useWidgetCapture()
  const toolDeps = useCopilotToolDeps()
  const appDeps = useCopilotAppDeps()
  const browserCalls = useCopilotBrowserCalls(toolDeps)
  if (import.meta.client && !lockHookRegistered) {
    lockHookRegistered = true
    onAppLocked(abortAllBrowserCalls)
  }
  const { prefs: copilotPrefs, setReasoning } = useCopilotPrefs()
  const dashboards = useDashboards()
  const runsState = useCopilotRunState()
  const runsReady = useCopilotRunsReady()

  // The Copilot's own model preference (independent of the codegen model).
  const model = usePersistedStringState<CopilotModelId>('nexow-copilot-model', DEFAULT_COPILOT_MODEL, isCopilotModel)

  const pending = useState<CopilotAttachment[]>('nexow-copilot-pending', () => [])
  // History: the saved conversation list + the active thread id.
  const conversations = useState<CopilotConversation[]>('nexow-copilot-conversations', () => [])
  const activeId = usePersistedNullableStringState('nexow-copilot-active')

  // Every conversation — the one on screen and every one still running in the
  // background — is a CopilotSession in the module-level registry, keyed by its id. A
  // run writes into its OWN session (captured by closure), so starting a new chat or
  // opening another thread never interrupts it. The composable exposes the ACTIVE
  // session's refs as the view below, so consumers see the same shape as before.

  // The open-thread TAB STRIP. `activeId` is which thread is on screen; this is which
  // ones are reachable in one click above it. Persisted so the strip survives a reload,
  // and deliberately separate from `conversations` (History): a tab is a view, closing
  // one never deletes the conversation.
  const openTabIdsRaw = usePersistedJsonState<string[]>('nexow-copilot-tabs', () => [], isTabIdList)
  const openTabIds = computed<string[]>(() => sanitizeTabIds(openTabIdsRaw.value))

  function setTabs(ids: string[]): void {
    // Replace, never mutate — usePersistedJsonState's write watch is shallow.
    openTabIdsRaw.value = ids
  }

  /** Make `id` a tab if it isn't one already. Every entry point onto a thread goes
   *  through here, so whatever is on screen is always represented in the strip. */
  function openTab(id: string): void {
    const next = withTab(openTabIds.value, id)
    if (next.length !== openTabIds.value.length) setTabs(next)
  }

  /** The session for the current view, minting an id + empty session on first use. */
  function activeSession(): CopilotSession {
    let id = activeId.value
    if (!id) {
      id = copilotUid()
      activeId.value = id
    }
    openTab(id)
    return ensureSession(id)
  }

  const messages = computed<CopilotMessage[]>(() =>
    (activeId.value ? getSession(activeId.value)?.messages.value : undefined) ?? []
  )
  const status = computed<CopilotStatus>(() =>
    (activeId.value ? getSession(activeId.value)?.status.value : undefined) ?? 'ready'
  )
  const sessionUsage = computed<TokenUsage>(() =>
    (activeId.value ? getSession(activeId.value)?.usage.value : undefined) ?? zeroUsage()
  )

  // ── How full the next request is ─────────────────────────────────────────
  //
  // Deliberately a ref driven by a watcher, NOT a computed. The value depends on the
  // serialised transcript, and a computed reading that would re-run on every streamed
  // token — re-stringifying the whole conversation, base64 images and all, hundreds of
  // times a turn. What actually moves the number is a message being added, a turn
  // settling, or an attachment being staged, so those are what it recomputes on.
  const contextTokens = ref(0)
  const contextRatio = computed(() => contextFillRatio(contextTokens.value, copilotContextLimit(model.value)))

  /** What one session's next request will occupy. A measurement covers messages
   *  [0, contextAt) exactly — system prompt included, since it was part of that same
   *  request — and everything after it is estimated on top. With no measurement (a
   *  thread restored from storage, or one just compacted) the whole thing is estimated. */
  function sessionContextTokens(s: CopilotSession): number {
    const msgs = s.messages.value
    const at = s.contextAt.value
    const measured = s.contextTokens.value
    return measured > 0 && at > 0 && at <= msgs.length
      ? measured + estimateContextTokens(buildHistory(msgs.slice(at)))
      : baseSystemTokens() + estimateContextTokens(buildHistory(msgs))
  }

  /** How full one session is, 0..1. Computed on the spot rather than read off
   *  `contextRatio`: that ref is driven by a watcher for the badge's sake, so it can
   *  still be a tick behind, and a threshold decision must not turn on flush timing. */
  function sessionContextRatio(s: CopilotSession): number {
    return contextFillRatio(sessionContextTokens(s), copilotContextLimit(model.value))
  }

  function recomputeContext(): void {
    const s = activeId.value ? getSession(activeId.value) : undefined
    contextTokens.value = s ? sessionContextTokens(s) : 0
  }

  if (import.meta.client) {
    watch(
      () => [activeId.value, messages.value.length, isStreamingId(activeId.value), pending.value.length] as const,
      () => recomputeContext(),
      { immediate: true }
    )
  }

  /** Read-only helper for the watcher above — `isStreaming` is declared below it. */
  function isStreamingId(id: string | null): boolean {
    return !!id && runningIds.has(id)
  }

  const isEmpty = computed(() => messages.value.length === 0)
  // The VIEW is streaming when the conversation on screen is running; ANY background
  // run keeps the header "AI active" pulse alive via anyStreaming.
  const isStreaming = computed(() => !!activeId.value && runningIds.has(activeId.value))
  // A durable run counts even when this tab holds no session for its conversation
  // (another device sent it): the header pulse and the History badge read the mirror.
  const anyStreaming = computed(() => runningIds.size > 0 || Object.values(runsState.value).some((r) => isActiveRunStatus(r.status)))
  const isRunning = (id: string) => runningIds.has(id) || isActiveRunStatus(runsState.value[id]?.status ?? '')
  /** The conversation on screen is executing on the server and this tab is only
   *  following it (its own stream dropped, or another device sent the turn). */
  const isRemoteRun = computed(() => {
    const s = activeId.value ? getSession(activeId.value) : undefined
    return !!s && !s.controller && !!s.remoteRunId && runningIds.has(s.id)
  })

  /** A tab's label. The saved conversation carries the title persistSession derived
   *  from the first user turn; a thread that hasn't been sent yet has no saved row, so
   *  fall back to its live transcript and finally to "New chat". */
  function tabTitle(id: string): string {
    const saved = conversations.value.find((c) => c.id === id)
    if (saved?.title.trim()) return saved.title
    // Skip a compaction summary: it is a user message structurally, but it is not
    // anything the user said, and naming a thread after it reads as gibberish.
    const firstUser = getSession(id)?.messages.value.find((m) => m.role === 'user' && !m.summary)
    const typed = firstUser?.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text?.trim()
    return typed ? typed.slice(0, 60) : t('copilot.newChat')
  }

  /** The open threads, in the order they were opened — what the tab strip renders. */
  const tabs = computed(() => openTabIds.value.map((id) => ({
    id,
    title: tabTitle(id),
    running: isRunning(id),
    active: id === activeId.value
  })))

  // ── Hydration + persistence ──────────────────────────────────────────────

  async function hydrate() {
    if (!import.meta.client || hydrated) return
    hydrated = true
    try {
      conversations.value = await listConversations()
      // Upgrade path: a thread left active by a build that predates the tab strip has
      // no tab, which would render an empty strip over a full transcript.
      if (activeId.value) openTab(activeId.value)
      if (activeId.value && !getSession(activeId.value)) {
        const c = await getConversation(activeId.value)
        if (c) {
          const s = ensureSession(c.id, { messages: c.messages, usage: c.usage ?? zeroUsage(), reasoningLevel: c.reasoningLevel })
          if (c.reasoningLevel) setReasoning(c.reasoningLevel)
          // A turn that was streaming when the tab died is either still running on
          // the server (mirror it) or really gone (mark it interrupted) — see
          // reconcileTail; never declared dead before the run mirror has answered.
          reconcileTail(s)
        }
      }
    } catch (err) {
      console.warn('[nexow] could not load Copilot history', err)
    }
  }
  void hydrate()

  // Cloud mode: another device's conversation writes land in the doc cache via the
  // realtime feed. Refresh the History list, and adopt the open thread's remote
  // version when it changed — but never mid-run (a streaming turn owns the
  // transcript; its own persist flushes over the remote row anyway).
  if (import.meta.client && !remoteApplierRegistered) {
    remoteApplierRegistered = true
    registerCollectionApplier('copilot', (ids) => {
      if (!hydrated) return
      void listConversations()
        .then((list) => {
          conversations.value = list
        })
        .catch(() => {})
      const id = activeId.value
      // Never adopt a remote row over a conversation that's mid-run here (its own
      // persist flushes over the remote copy anyway).
      if (id && ids.includes(id) && !isSessionRunning(id)) {
        void getConversation(id)
          .then((c) => {
            // A remote DELETE of the open thread leaves the in-memory transcript
            // alone (it becomes an unsaved working copy — nothing is destroyed).
            if (!c) return
            ensureSession(id, { messages: c.messages, usage: c.usage ?? zeroUsage(), reasoningLevel: c.reasoningLevel })
          })
          .catch(() => {})
      }
      // A conversation this tab is only MIRRORING (its turn runs on the server) gets
      // the server's own writes: the settled answer lands here as a doc change, often
      // before the run row reports 'done'.
      for (const s of allSessions()) {
        if (!ids.includes(s.id) || s.controller || !s.remoteRunId) continue
        void adoptSettledTurn(s)
      }
    })
  }

  // ── Durable runs: mirror what the server is doing ──────────────────────────
  //
  // In platform mode a turn executes on the server as a `copilot_runs` row. This tab
  // sees every row of the account through useCopilotRuns; here is what it does with
  // them: paint a run's checkpoint into the conversation while it runs (another
  // device sent it, or this tab's own stream dropped), adopt the finished doc when it
  // settles, and put a parked trade confirmation in front of the user.
  if (import.meta.client && !runsListenerRegistered) {
    runsListenerRegistered = true
    onCopilotRunsChange((runs) => applyMirroredRuns(runs))
  }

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

  if (import.meta.client) {
    watch(() => copilotPrefs.value.reasoningLevel, () => {
      const id = activeId.value
      const s = id ? getSession(id) : undefined
      if (s && s.messages.value.length > 0) {
        s.reasoningLevel = copilotPrefs.value.reasoningLevel
        schedulePersist(s)
      }
    })
  }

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

  /** A conversation loaded from storage whose last assistant turn never settled — the
   *  tab reloaded while it was streaming — is decorated: its still-running steps are
   *  closed and an "interrupted" card is appended (any widgets it had started building
   *  finish server-side via the widgets:build sweep and appear on the canvas). Returns
   *  the decorated messages, or null when the tail is already settled. */
  function decorateStaleRun(msgs: CopilotMessage[]): CopilotMessage[] | null {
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

  // ── Attachments (unchanged behaviour) ────────────────────────────────────

  function open() {
    copilotOpen.value = true
  }
  function addAttachment(att: CopilotAttachment) {
    pending.value = [...pending.value, att]
  }
  function removeAttachment(id: string) {
    pending.value = pending.value.filter((a) => a.id !== id)
  }
  function clearPending() {
    pending.value = []
  }

  function readFile(file: File, as: 'dataURL' | 'text'): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
      if (as === 'dataURL') reader.readAsDataURL(file)
      else reader.readAsText(file)
    })
  }

  async function attachFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      try {
        const isImage = file.type.startsWith('image/')
        const url = await readFile(file, 'dataURL')
        if (isImage) {
          addAttachment({ id: copilotUid(), kind: 'image', name: file.name, mediaType: file.type || 'image/png', url, size: file.size, source: t('copilot.upload') })
        } else {
          const text = await readFile(file, 'text')
          addAttachment({ id: copilotUid(), kind: 'data', name: file.name, mediaType: file.type || 'text/plain', url, text, size: file.size, source: t('copilot.upload') })
        }
      } catch {
        notify({ level: 'error', title: t('copilot.attachError', { name: file.name }) })
      }
    }
  }

  // ── Building the Anthropic request ───────────────────────────────────────

  /** Map the transcript to Anthropic message params. User turns carry multimodal
   *  content (text + images + inlined data); assistant turns carry their answer
   *  (or reasoning / error, so a hole can never become two user turns in a row). */
  function buildHistory(upto: CopilotMessage[]): Array<{ role: 'user' | 'assistant', content: unknown }> {
    return buildCopilotHistory(upto)
  }


  // ── The send / stream / tool loop ────────────────────────────────────────

  /** Live mutation helpers over the last assistant message's timeline — the shared
   *  recorder (also what the server run engine records with), bound to the live
   *  reactive `events` array so delta painting stays an in-place string append. */
  function makeEventSink(session: CopilotSession, assistantMsgId: string) {
    return createCopilotEventRecorder(() => session.messages.value.find((m) => m.id === assistantMsgId)?.events)
  }

  function setAssistantStatus(session: CopilotSession, id: string, s: CopilotMessage['status']) {
    const m = session.messages.value.find((mm) => mm.id === id)
    if (m) m.status = s
  }

  function authGateMessage(): CopilotMessage {
    return {
      id: copilotUid(),
      role: 'assistant',
      events: [{ id: copilotUid(), type: 'auth_gate' }],
      status: 'error',
      createdAt: Date.now()
    }
  }

  /** Platform mode needs a session; private/BYOK mode needs the user's key (for
   *  Claude, or for the chosen builder provider). */
  function needsAuthGate(): boolean {
    return (mode.value === 'platform' && !auth.isAuthenticated.value)
      || (mode.value === 'private' && !builder.privateReady.value)
  }

  // ── Compaction ───────────────────────────────────────────────────────────

  /** What a compaction attempt did. 'aborted' is distinct from 'failed' because the
   *  caller has to honour Stop — see the auto-compact call site in runSend. */
  type CompactOutcome = 'compacted' | 'skipped' | 'failed' | 'aborted'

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
        : await builder.createPrivateClient(apiKey.value)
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

  /**
   * Submit the composer: text + any staged attachments, then run the agent loop.
   *
   * TOTAL BY CONTRACT. The panel calls this from an event handler with no catch, and a
   * turn is bracketed by a `streaming` session status that gates the composer — so a
   * rejection escaping here is a Copilot that is locked with nothing on screen to say
   * why. runSend owns per-turn recovery; this owns the guarantee that SOMETHING always
   * settles, including for the pre-flight work that runs before the turn exists.
   *
   * Resolves TRUE when the turn was accepted (a user bubble is on screen and owns the
   * text from here on) and FALSE when it was refused. The composer plays its vanish and
   * clears itself BEFORE this is called, so a caller that ignores a `false` has shown
   * the user their message dissolving into nothing — CopilotChatTab hands it back.
   */
  async function send(text: string, opts: CopilotSendOptions = {}): Promise<boolean> {
    // What the turn bound itself to, reported back the moment both exist. NOT re-read
    // from activeSession() here: the run deliberately captures its session up front so
    // it keeps streaming into its own transcript when the user opens another thread
    // mid-run — and re-reading would settle whichever thread happens to be on screen.
    // Also not captured before the call: activeSession() CREATES a session, and send()
    // no-ops on empty input, which would leave an empty tab behind.
    let bound: { session: CopilotSession, assistantId: string } | null = null
    let accepted = false
    try {
      accepted = await runSend(text, (b) => {
        bound = b
        try {
          opts.onBound?.({ conversationId: b.session.id, assistantId: b.assistantId })
        } catch {
          /* a listener's failure is not the turn's */
        }
      }, opts)
    } catch (err) {
      console.error('[nexow] copilot turn failed outside its own error handling', err)
      notify({ level: 'error', title: t('copilot.sendError') })
    } finally {
      // The composer is gated on the RUN REGISTRY, not on the session status — so a
      // leaked `runningIds` entry is the thing that locks the panel, and it is only
      // cleared by the inner finally, which a throw before that try never reaches.
      // Two more ways the same throw surfaces, depending on exactly where it landed:
      // a bubble left spinning, and a session left 'streaming'. Checked independently
      // because the setup between them is not atomic — a turn that settled normally
      // is none of the three, so this can never clobber a real done/error result.
      const b = bound as { session: CopilotSession, assistantId: string } | null
      const turn = b ? b.session.messages.value.find((m) => m.id === b.assistantId) : undefined
      // A turn this tab now only FOLLOWS (its stream dropped, the server still runs it)
      // is running on purpose: runSend kept its lock and handed it to the mirror. Taking
      // that for a leak failed a live server turn as "interrupted" the moment send()
      // returned — the exact case durable runs exist for.
      const followed = !!b && !!b.session.remoteRunId && !b.session.controller
      const stuck = !!b && !followed
        && (isRunning(b.session.id) || turn?.status === 'running' || b.session.status.value === 'streaming')
      if (b && stuck) {
        markStopped(b.session.id)
        b.session.status.value = 'error'
        if (turn && turn.status === 'running') {
          turn.status = 'error'
          turn.events?.push({ id: copilotUid(), type: 'error', message: t('copilot.streamInterruptedInline') })
        }
      }
    }
    // A turn that got as far as its bubble owns the text, however it then ended: the
    // failure is on screen to read and retry. Only a throw BEFORE that leaves nothing
    // behind, and that is the case the composer has to take its text back for.
    return accepted || !!bound
  }

  /**
   * Clear a run lock that provably belongs to no run.
   *
   * `runningIds` is what blocks a second turn, and it is the only one of the three
   * per-turn locks that survives a run dying somewhere its own `finally` can't reach.
   * A session in the registry with `controller === null` cannot be mid-turn — runSend
   * assigns the controller before markRunning and clears it after markStopped, with no
   * await inside either pair, so no reader can observe the gap. A lock in that state is
   * therefore leaked, and leaving it is a Copilot that refuses every message for the
   * rest of the session with nothing on screen to explain it.
   *
   * Returns true when it cleared one (the caller may proceed).
   */
  function releaseStaleLock(id: string): boolean {
    if (!runningIds.has(id)) return true
    const s = getSession(id)
    // A remoteRunId with no controller is a turn executing on the server that this
    // tab is following — mid-turn, not leaked.
    if (s?.controller || s?.remoteRunId) return false
    console.warn('[nexow] copilot released a leaked run lock', id)
    markStopped(id)
    return true
  }

  async function runSend(text: string, onBind: (b: { session: CopilotSession, assistantId: string }) => void, opts: CopilotSendOptions = {}): Promise<boolean> {
    const body = text.trim()
    const takePending = opts.takePending !== false
    if (!body && (!takePending || pending.value.length === 0)) return false
    // The TARGET conversation: the one on screen, or the one the caller named (Kwami's
    // own thread). Busy blocks a second turn into the SAME conversation while one is
    // running. To run another in parallel the user opens a New chat first.
    //
    // A REFUSAL, not a no-op. The composer has already dissolved the text and cleared
    // itself by the time send() runs, so returning silently is the user watching their
    // message vanish into nothing at all — no bubble, no error, no way to tell whether
    // it was sent. Say so, and report it so the text can go back where they typed it.
    const targetId = opts.conversationId ?? activeId.value
    if (targetId && runningIds.has(targetId) && !releaseStaleLock(targetId)) {
      if (!opts.conversationId) {
        notify({ level: 'info', title: t('copilot.busyTitle'), description: t('copilot.busyBody'), record: false, force: true })
      }
      return false
    }

    // Bind this run to its conversation NOW, up front. Everything below writes into
    // `session` (captured), so if the user starts a new chat or opens another thread
    // mid-run, this one keeps streaming into its own transcript. A named conversation
    // that isn't loaded is read from storage first — sending into an empty session
    // would ship the model a history of nothing.
    const session = opts.conversationId ? await sessionFor(opts.conversationId) : activeSession()
    // Hold the run lock across the awaited pre-flight. That window can last
    // seconds; without it a second Enter starts a parallel turn in the same
    // thread (consecutive user bubbles, two Anthropic calls, the follow-up
    // looking like "AI unavailable"). Released before auto-compact, which
    // takes the same lock for itself.
    const stopEpoch = session.stopEpoch ?? 0
    markRunning(session.id)

    // Pre-flight, tolerated rather than required. Both read storage — the second also
    // re-reads the account vault — so on a flaky connection either can reject, and a
    // rejection HERE happened before the user's message was appended: they tapped send
    // and nothing whatsoever occurred. No bubble, no error, no spinner, their text gone
    // from the composer. Whatever these two would have refreshed is already in memory
    // from boot, so the turn goes out on that.
    //
    // ON A DEADLINE for the same reason, because tolerating a rejection only covers half
    // of it: in cloud mode the key lives in the account vault, whenHydrated() resolves
    // off `$fetch('/api/vault/list')`, and that fetch carries no timeout of its own. A
    // request that stalls rather than fails leaves the promise pending FOREVER — an
    // await no catch can reach, holding the turn one line above the point where the
    // user's bubble gets appended. That is the same symptom as the rejection above, in
    // its worst form: it is latched (whenHydrated hands every later caller the same
    // dead promise), so every message for the rest of the session dissolves into
    // silence until a reload. Waiting is optional; answering is not.
    try {
      await withDeadline((async () => {
        await whenHydrated()
        await ensurePlatformAiWhenSignedIn()
      })(), PREFLIGHT_TIMEOUT_MS)
    } catch (err) {
      console.warn('[nexow] copilot AI-mode pre-flight failed — sending with the loaded settings', err)
    }
    markStopped(session.id)
    if ((session.stopEpoch ?? 0) !== stopEpoch) return false

    // Nearly full: fold the old turns away BEFORE this question is appended, so the
    // summary card lands above it in the timeline rather than between the user and the
    // answer. Single-shot and tolerated — a compaction that fails or is declined just
    // means this turn goes out on the full history, which still works.
    if (sessionContextRatio(session) >= COPILOT_COMPACT_AUTO) {
      const outcome = await compactSession(session, { auto: true }).catch((): CompactOutcome => 'failed')
      // Stop pressed during the fold cancels the SEND too, not just the fold — the
      // compaction is the first thing the turn did, and there is no bubble yet, so
      // carrying on would run the turn the user just cancelled. Refusing here hands
      // their text back to the composer (see send()).
      if (outcome === 'aborted') return false
    }
    if ((session.stopEpoch ?? 0) !== stopEpoch) return false
    markRunning(session.id)

    const parts: CopilotPart[] = [
      ...(takePending ? pending.value.map((attachment): CopilotPart => ({ type: 'attachment', attachment })) : []),
      ...(body ? [{ type: 'text', text: body } as CopilotPart] : [])
    ]
    const userMsg: CopilotMessage = {
      id: copilotUid(),
      role: 'user',
      parts,
      createdAt: Date.now(),
      ...(opts.via ? { via: opts.via } : {})
    }
    // True only on the conversation's very first user turn — checked BEFORE userMsg is
    // appended below, so it can only ever be true once per session's lifetime (every
    // later send sees its own prior user message and skips this).
    const isFirstTurn = !!body && !session.messages.value.some((m) => m.role === 'user')

    // Stamp a matching quick-reply on the most recent unanswered ask so the pick
    // stays checked in the timeline after this turn.
    if (body) {
      outer: for (let mi = session.messages.value.length - 1; mi >= 0; mi--) {
        const msg = session.messages.value[mi]!
        if (msg.role !== 'assistant' || !msg.events?.length) continue
        for (let ei = msg.events.length - 1; ei >= 0; ei--) {
          const ev = msg.events[ei]!
          if (ev.type !== 'tool' || !ev.ask?.options?.length || ev.ask.selected) continue
          if (ev.ask.options.includes(body)) {
            ev.ask = { ...ev.ask, selected: body }
          }
          break outer
        }
      }
    }

    if (needsAuthGate()) {
      markStopped(session.id)
      session.messages.value = [...session.messages.value, userMsg, authGateMessage()]
      session.status.value = 'error'
      clearPending()
      // Accepted: the message IS on screen, above a gate that says what it needs.
      return true
    }

    const assistantMsg: CopilotMessage = { id: copilotUid(), role: 'assistant', events: [], status: 'running', createdAt: Date.now() }
    session.messages.value = [...session.messages.value, userMsg, assistantMsg]
    // Both halves the outer guarantee needs now exist: which conversation this turn
    // owns, and which bubble in it. Reported HERE — the FIRST line after the spinner
    // is on screen — so every statement from this point on is covered. The gap between
    // painting a spinner and reaching the run's own try is exactly where a freeze hides.
    onBind({ session, assistantId: assistantMsg.id })
    if (takePending) clearPending()
    session.status.value = 'streaming'
    // A spoken turn may run on a quicker model and dial than the picker's (Kwami's
    // "quick replies"). Only Claude takes a Claude id: private mode on another provider
    // keeps the picker's model. Read HERE, after the bubble is bound — the first prefs
    // read is inside the window send()'s rescue covers.
    const turnModel = opts.model && isCopilotModel(opts.model) && (mode.value !== 'private' || builder.isClaude.value) ? opts.model : model.value
    const turnReasoning = opts.reasoningLevel ?? copilotPrefs.value.reasoningLevel
    session.reasoningLevel = turnReasoning
    // Where the user is, as of this turn — only when the model can act on the app.
    // Rides on the user turn (not the cached system prompt; see appStateSummary), so it
    // is stamped onto the message before the history is built and the turn persisted.
    // Read HERE (after the bubble is bound) for the same reason as the prefs above.
    const appEnabled = copilotPrefs.value.appEnabled !== false
    const context = appEnabled ? appStateContext(session, userMsg.id) : undefined
    if (context) {
      userMsg.context = context
      const live = session.messages.value.find((m) => m.id === userMsg.id)
      if (live) live.context = context
    }
    // Persist the user turn immediately so the conversation is in History from the
    // first message — even if it's still building when the user walks away from it.
    void persistSession(session)
    // Name the chat from its opening message — fire-and-forget, in parallel with the
    // turn itself (see requestConversationTitle) rather than blocking it.
    if (isFirstTurn) requestConversationTitle(session, body)

    const controller = new AbortController()
    session.controller = controller
    session.remoteRunId = null
    markRunning(session.id)
    let usage = zeroUsage()
    // Flipped by the first onUsage callback — see the measurement note there.
    let firstRound = true
    // Wall-clock for the WHOLE turn (every round of the tool loop) — what the user
    // actually waits, shown next to the tokens it spent.
    const startedAt = Date.now()
    // Platform mode executes the turn as a durable SERVER run (see ~/copilot/copilotRun.ts):
    // the loop, its tools and the settled answer all live server-side, this tab only
    // streams the steps. `detached` is set when this tab's stream ended before the turn
    // did — the turn is still running; the run mirror takes over painting it.
    //
    // CLOUD STORAGE ONLY. A server run sees the account through its user_docs rows —
    // screens, widgets, wires — and persists the settled turn there too. In privacy
    // mode (storage 'local') those rows do not exist: the run answered "no active
    // screen" for a canvas full of widgets, and would have written the conversation
    // to the cloud the user opted out of. Those turns run the browser loop instead,
    // whose tools read the local stores (platform credits still relay through
    // /api/copilot/stream).
    const serverRun = mode.value === 'platform' && isCloudMode()
    // Whether a copilot_runs row exists for this turn. Only then does the server write
    // the turn's usage event; a server run that never started falls back to the
    // browser loop, and that turn's usage is recorded here like any browser turn.
    let ranOnServer = false
    let detached = false
    await toolDeps.ensureConnectionsLoaded().catch(() => {})

    /** Append an event to THIS turn's message (the timeline the UI paints). */
    const pushEvent = (event: CopilotEvent) =>
      session.messages.value.find((m) => m.id === assistantMsg.id)?.events?.push(event)
    /** Mark the turn failed with one explanatory line. */
    const failTurn = (message: string) => {
      pushEvent({ id: copilotUid(), type: 'error', message })
      setAssistantStatus(session, assistantMsg.id, 'error')
      session.status.value = 'error'
    }

    try {
      // INSIDE the try on purpose. Both used to run after `status = 'streaming'` and
      // before it, so a throw from either (buildHistory walks every prior turn's
      // content, including attachments) escaped send() with the session pinned to
      // 'streaming' and the assistant message pinned to 'running' — a Copilot frozen
      // mid-thought with nothing on screen to explain it and no way back but a reload.
      const history = buildHistory(session.messages.value.filter((m) => m.id !== assistantMsg.id))
      const { onEvent, onProgress, onCrew } = makeEventSink(session, assistantMsg.id)
      // ROUND ONE ONLY is the context measurement: its input is exactly system +
      // history, the conversation as it stood when the user hit send. Later rounds
      // carry the turn's own tool traffic, which is discarded when the turn ends
      // (buildHistory keeps only the answer text), so counting them would report a
      // prompt size that never existed.
      const onUsage = (u: TokenUsage, first = firstRound) => {
        if (first && firstRound) {
          firstRound = false
          const idx = session.messages.value.findIndex((m) => m.id === assistantMsg.id)
          session.contextTokens.value = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens
          session.contextAt.value = idx >= 0 ? idx : session.messages.value.length
          recomputeContext()
        }
        usage = addUsage(usage, u)
      }
      const scope = {
        connectors: copilotPrefs.value.connectorsEnabled,
        widgets: copilotPrefs.value.widgetsEnabled,
        trading: copilotPrefs.value.tradingEnabled,
        app: appEnabled
      }

      const runLocalLoop = async () => {
        // Browser-owned loop: BYOK talks to Anthropic directly; platform without a
        // local key relays each round through /api/copilot/stream. Used for private
        // mode and as a fallback when the durable run cannot even start.
        // Private mode runs on the chosen builder provider (Claude, or DeepSeek / Grok /
        // OpenRouter on their own key); the platform fallback with a local Anthropic key
        // stays on Claude.
        // A crew needs a direct connection to the model: the platform relay
        // (/api/copilot/stream) is one credit-gated POST per round, and eight lanes
        // would run into the codegen rate limit. The user's own key talks direct.
        const direct = mode.value === 'private' || hasKey.value
        const client = mode.value === 'private'
          ? await builder.createPrivateClient(apiKey.value)
          : hasKey.value
            ? await createBrowserAnthropic(apiKey.value)
            : createPlatformAnthropic()
        const connectionsSummary = toolDeps.connectionsSummary()
        // The widget list lives in the turn's <app_state> block when the app group is
        // on — in the cached system prompt it re-wrote the cache on every screen switch.
        const widgetsSummary = context ? '' : toolDeps.widgetsSummary()
        const system = withSpokenTurn(cachedSystem(buildCopilotSystemPrompt({
          connectionsSummary,
          widgetsSummary,
          tradingEnabled: copilotPrefs.value.connectorsEnabled && copilotPrefs.value.tradingEnabled,
          crew: direct,
          app: appEnabled
        })), opts.spoken)
        const tuning = copilotTuningFor(turnModel, turnReasoning)
        const baseTools = makeCopilotExecutor(toolDeps.buildDeps({ app: appEnabled, signal: controller.signal, conversationId: session.id }), { onProgress })
        // "Undo that" after this turn restores the layout as it was before it.
        beginLayoutCheckpoint(session.id)
        // Claude lanes run on the crew model; another provider's lanes run on the model
        // the user picked there (a Claude id would mean nothing to it).
        const claudeLanes = mode.value !== 'private' || builder.isClaude.value
        const executeTool: ToolExecutor = async (name, input, toolUseId) => {
          if (name !== RUN_AGENTS_TOOL) return baseTools(name, input, toolUseId)
          const stops = registerLaneStops(toolUseId)
          try {
            return await runCopilotCrew({
              toolUseId,
              input,
              client: client as unknown as AnthropicLike,
              model: claudeLanes ? CREW_MODEL : turnModel,
              tuning: claudeLanes ? CREW_TUNING : tuning,
              system: cachedSystem(buildCrewLanePrompt({ connectionsSummary, widgetsSummary })),
              serverTools: copilotPrefs.value.webSearch ? COPILOT_SERVER_TOOLS : [],
              clientTools: crewLaneClientTools(scope),
              makeExecutor: (_laneId, laneProgress) => makeCopilotExecutor(toolDeps.buildDeps(), { onProgress: laneProgress }),
              onOp: (op) => onCrew(toolUseId, op),
              signal: controller.signal,
              laneSignal: (laneId) => stops.signalFor(laneId),
              maxTokens: CREW_LANE_MAX_TOKENS
            })
          } finally {
            stops.release()
          }
        }
        try {
          await runCopilotAgentLoop({
            client: client as unknown as AnthropicLike,
            model: turnModel,
            maxTokens: COPILOT_MAX_TOKENS,
            thinking: tuning.thinking,
            outputConfig: tuning.outputConfig,
            system,
            messages: history,
            serverTools: copilotPrefs.value.webSearch ? COPILOT_SERVER_TOOLS : [],
            clientTools: direct ? [...copilotClientTools(scope), copilotCrewTool()] : copilotClientTools(scope),
            executeTool,
            onEvent,
            onUsage: (u) => onUsage(u),
            maxRounds: COPILOT_MAX_ROUNDS,
            phoneMaxRounds: COPILOT_PHONE_MAX_ROUNDS,
            signal: controller.signal
          })
        } finally {
          endLayoutCheckpoint(session.id)
        }
      }

      if (serverRun) {
        // The server owns this turn from here. What goes up is everything it needs to
        // run with no browser: the Anthropic-shaped history, the user turn as it sits
        // in the doc (so a settle can recreate it), the dial, and which screen the user
        // is looking at (where create_widget lands). Images ride in the history only —
        // the doc copy is stripped, exactly as the cloud sanitizer strips it.
        const active = dashboards.activeDashboard.value
        const request: CopilotRunRequest = {
          conversationId: session.id,
          turnId: assistantMsg.id,
          model: turnModel,
          reasoningLevel: turnReasoning,
          webSearch: copilotPrefs.value.webSearch,
          scope,
          history,
          userText: body,
          userMessage: stripHeavyAttachments(userMsg),
          activeScreenId: active?.id,
          workspaceId: dashboards.activeWorkspaceId.value,
          ...(opts.spoken ? { spoken: opts.spoken } : {}),
          // This tab can answer the app tools' browser calls; the server offers the
          // app group only when a client says so (an older tab never could).
          ...(appEnabled ? { browserTools: true, originTab: originId(), ...(context ? { context } : {}) } : {})
        }
        try {
          let streamRunId = ''
          const end = await startCopilotRun(request, {
            onRun: (runId) => {
              ranOnServer = true
              if (controller.signal.aborted) { void cancelCopilotRun(runId); return }
              streamRunId = runId
              session.remoteRunId = runId
              const turn = session.messages.value.find((m) => m.id === assistantMsg.id)
              if (turn) turn.runId = runId
            },
            onFrame: (frame) => {
              if (frame.type === 'event') onEvent(frame.ev)
              else if (frame.type === 'progress') {
                onProgress(frame.toolUseId, frame.patch)
                // The server asks this tab to carry something out (an app tool, the
                // user's yes) — or stopped waiting for it.
                if (frame.patch.browserCall) browserCalls.handle(frame.patch.browserCall, frame.toolUseId)
                else if (frame.patch.browserCall === null && streamRunId) browserCalls.cleared(streamRunId, frame.toolUseId)
              }
              else if (frame.type === 'crew') onCrew(frame.toolUseId, frame.op)
              else if (frame.type === 'usage') onUsage(frame.usage, frame.first)
            }
          }, { signal: controller.signal })

          if (end.kind === 'detached') {
            // The connection ended, the turn did not: it is checkpointed on the server
            // and either finishes there within the grace or is resumed by the sweep. Keep
            // the bubble running and hand it to the mirror — a user who closes a laptop
            // lid mid-answer must find the answer, not an "interrupted" card.
            detached = true
            useCopilotRuns().refreshNow()
            return true
          }
          if (end.kind === 'already-ran') {
            // A retried POST for a turn the server already finished: the answer is in
            // the doc.
            detached = true
            void adoptSettledTurn(session)
            return true
          }
          if (end.kind === 'error') {
            if (end.frame.code === 'insufficient_credits') failTurn(t('copilot.needCreditsInline'))
            else failTurn(runErrorMessage(end.frame.code, end.frame.message))
            return true
          }
          usage = end.usage.usage
        } catch (err) {
          if (
            err instanceof InsufficientCreditsError
            || err instanceof AuthRequiredError
            || err instanceof AiUnavailableError
          ) throw err
          // The durable run never started (no service-role client, insert failed,
          // platform codegen off). Falling back keeps Copilot usable instead of
          // painting that as "the AI service is temporarily unavailable".
          console.warn('[nexow] copilot durable run failed to start — falling back', err)
          await runLocalLoop()
        }
      } else {
        await runLocalLoop()
      }
      // The loop finished — but "finished" is not the same as "answered". A turn that
      // emitted no event at all produced nothing to read, and marking it done painted a
      // blank COPILOT block the user could neither understand nor retry. That happens
      // when the stream dies before the first token; the transport raises it in platform
      // mode, and this covers the BYOK path (and any future silent early return).
      const produced = session.messages.value.find((m) => m.id === assistantMsg.id)?.events?.length ?? 0
      if (!produced) {
        failTurn(t('copilot.streamInterruptedInline'))
      } else {
        setAssistantStatus(session, assistantMsg.id, 'done')
        session.status.value = 'ready'
      }
    } catch (err) {
      if (controller.signal.aborted) {
        pushEvent({ id: copilotUid(), type: 'interrupted' })
        if (session.remoteRunId) {
          // Keep the durable run locked and mirrored until the server acknowledges a
          // terminal state. An in-flight external mutation may still finish.
          detached = true
        } else {
          setAssistantStatus(session, assistantMsg.id, 'done')
          session.status.value = 'ready'
        }
      } else if (err instanceof InsufficientCreditsError) {
        // Platform mode, out of credits: point to the top-up / upgrade path.
        failTurn(t('copilot.needCreditsInline'))
      } else if (err instanceof AuthRequiredError) {
        pushEvent({ id: copilotUid(), type: 'auth_gate' })
        setAssistantStatus(session, assistantMsg.id, 'error')
        session.status.value = 'error'
      } else if (isProviderOutOfFunds(err)) {
        // BYOK mode: the key is the USER's, so their own Anthropic account is empty.
        // Here the provider is right — just say it in words, not as a raw 400 blob.
        failTurn(t('copilot.ownKeyOutOfCreditsInline'))
      } else if (err instanceof AiUnavailableError) {
        // The PROVIDER is down / out of funds / rate-limiting — not the user's problem
        // and not their credits (nothing was charged). Say so plainly instead of
        // relaying "your credit balance is too low", which means the operator's account.
        failTurn(t(err.rateLimited ? 'copilot.aiRateLimitedInline' : 'copilot.aiUnavailableInline'))
      } else if (err instanceof AiStreamInterruptedError) {
        // The stream ended before the answer did. Nothing was charged and there is
        // nothing to fix — say that instead of leaking 'ai_stream_interrupted'.
        failTurn(t('copilot.streamInterruptedInline'))
      } else {
        failTurn(t('copilot.error', { msg: err instanceof Error ? err.message : String(err) }))
      }
    } finally {
      session.controller = null
      // A detached turn keeps its lock: it is still running, on the server, and the
      // mirror (not this finally) settles it. Everything below is about a turn that
      // ended here.
      if (!detached) {
        session.remoteRunId = null
        markStopped(session.id)
      }
      // Platform mode just settled credits server-side — sync the displayed balance.
      if (mode.value === 'platform') credits.refresh()
      // Stamp the turn's cost onto the message here, not on the success path: a turn
      // that errored or was stopped mid-flight still spent the tokens it spent.
      const turn = detached ? undefined : session.messages.value.find((m) => m.id === assistantMsg.id)
      if (turn) {
        turn.durationMs = Date.now() - startedAt
        const stamped = usageForAnswerDisplay(
          usage.inputTokens + usage.outputTokens > 0 ? usage : null,
          assistantText(turn)
        )
        if (stamped) turn.usage = stamped
        // Last-resort settle. Every branch above already resolves the turn, but a throw
        // from anywhere unforeseen (or a future edit) must not be able to leave it
        // 'running': that is a spinner that never stops, a composer that stays locked
        // behind isStreaming, and no error anywhere to say why. Keyed on the turn still
        // being running right now, so it cannot clobber a real done/error status.
        if (turn.status === 'running') {
          failTurn(t('copilot.streamInterruptedInline'))
        }
      }
      if (!detached && usage.inputTokens + usage.outputTokens > 0) {
        session.usage.value = addUsage(session.usage.value, usage)
        // A server run wrote its own usage event (Account → Usage) when it settled;
        // recording it here too would count the turn twice.
        if (!ranOnServer) void recordUsage({ kind: 'copilot', mode: mode.value, model: turnModel, label: body || t('copilot.untitled'), usage })
      }
      // The crew's lanes ran on their own model; on a browser turn they are recorded
      // as their own usage row (a server run writes that row itself).
      const crewUsage = !detached && !ranOnServer ? crewUsageOf(turn?.events) : undefined
      if (crewUsage && crewUsage.inputTokens + crewUsage.outputTokens > 0) {
        const laneModel = mode.value !== 'private' || builder.isClaude.value ? CREW_MODEL : model.value
        void recordUsage({ kind: 'copilot', mode: mode.value, model: laneModel, label: `${body || t('copilot.untitled')} · crew`, usage: crewUsage })
      }
      if (!detached) schedulePersist(session)
    }
    return true
  }

  /**
   * Stop ONE agent of a crew. A crew on the user's own key runs in this tab and stops
   * at once; a crew inside a server run is stopped through the run (any device), found
   * by the message whose run_agents step holds the lane.
   */
  async function stopCrewLane(laneId: string): Promise<boolean> {
    if (stopLocalLane(laneId)) return true
    for (const s of allSessions()) {
      for (const m of s.messages.value) {
        const holds = m.events?.some((e) => e.type === 'tool' && e.crew?.lanes.some((l) => l.id === laneId))
        if (!holds) continue
        const runId = m.runId ?? (s.remoteRunId || undefined)
        if (!runId) return false
        const ok = await stopCopilotRunLane(runId, laneId)
        if (!ok) notify({ level: 'error', title: t('copilot.crew.stopFailed') })
        return ok
      }
    }
    return false
  }

  /** What a server-run failure code says to the user (the server's own wording is
   *  the fallback for codes this build does not know). */
  function runErrorMessage(code: CopilotRunErrorCode | string, message?: string): string {
    switch (code) {
      case 'insufficient_credits': return t('copilot.needCreditsInline')
      case 'ai_unavailable': return t('copilot.aiUnavailableInline')
      case 'ai_rate_limited': return t('copilot.aiRateLimitedInline')
      case 'timeout': return t('copilot.runTimeoutInline')
      case 'interrupted': return t('copilot.streamInterruptedInline')
      default: return t('copilot.error', { msg: message || code })
    }
  }

  /** The user turn as the server should store it: attachments without their inline
   *  data (the cloud sanitizer's rule — the model already has them in the history). */
  function stripHeavyAttachments(m: CopilotMessage): CopilotMessage {
    const copy = JSON.parse(JSON.stringify(m)) as CopilotMessage
    for (const part of copy.parts ?? []) {
      if (part.type === 'attachment' && part.attachment.url.length > 2048) part.attachment.url = ''
    }
    return copy
  }

  /** Cancel the in-flight run on the conversation currently in view (or `id` — Kwami
   *  stops ITS thread whatever is on screen) — the tab's own stream, or a server run
   *  this tab is only following. The server is told FIRST so the route reads the
   *  disconnect that follows as a Stop, not as a lost tab. */
  function stop(target?: string) {
    const id = typeof target === 'string' ? target : activeId.value
    const s = id ? getSession(id) : undefined
    if (!s) return
    s.stopEpoch = (s.stopEpoch ?? 0) + 1
    const runId = s.remoteRunId
    // Speech, consent gates and local tools stop immediately, independently of network.
    s.controller?.abort()
    if (!s.controller && !runId) markStopped(s.id)
    if (runId) {
      abortRunBrowserCalls(runId)
      void cancelCopilotRun(runId, fetch, true).then(() => {
        useCopilotRuns().refreshNow()
      }).catch((err) => {
        // The remote job may still be alive: never claim cancellation succeeded.
        notify({ level: 'error', title: t('copilot.stopUnconfirmed'), description: err instanceof Error ? err.message : String(err) })
        useCopilotRuns().refreshNow()
      })
    }
  }

  /** Re-run the last user turn (drops a trailing assistant turn first). */
  async function regenerate() {
    if (isStreaming.value) return
    const session = activeSession()
    const msgs = session.messages.value
    const last = msgs[msgs.length - 1]
    // Retrying a partial turn must not repeat irreversible actions already completed.
    if (last?.events?.some(e => e.type === 'tool' && e.status === 'done' && ['messages', 'community_post', 'place_order', 'close_position', 'transfer', 'wallet_transfer', 'widget_invoke'].includes(e.name))) {
      notify({ level: 'info', title: t('copilot.retryHasEffects') })
      return
    }
    let prompt = ''
    if (last?.role === 'assistant') {
      const prevUser = msgs[msgs.length - 2]
      prompt = prevUser?.parts?.find((p): p is Extract<CopilotPart, { type: 'text' }> => p.type === 'text')?.text ?? ''
      session.messages.value = msgs.slice(0, -1)
    }
    if (prompt) await send(prompt)
  }

  // ── Conversations (History) ──────────────────────────────────────────────

  /** Start a fresh thread. Any conversation still running keeps building in the
   *  background — it was persisted at send time, so it stays in History with a live
   *  "running" badge until it settles. */
  function newChat() {
    const prev = activeId.value
    if (prev) dropSessionIfIdle(prev)
    const id = copilotUid()
    ensureSession(id)
    activeId.value = id
    openTab(id)
    pending.value = []
    copilotTab.value = 'chat'
  }
  // Header "clear chat" button starts a new thread (history is preserved).
  const clearConversation = newChat

  async function loadConversations() {
    if (!import.meta.client) return
    conversations.value = await listConversations()
  }

  /** Open a saved (or still-running) conversation. If it's running, this shows it
   *  live — it is NOT interrupted. */
  /** The session for a conversation, loaded from storage when this tab hasn't opened
   *  it yet. Does NOT put it on screen. */
  async function sessionFor(id: string): Promise<CopilotSession> {
    const existing = getSession(id)
    if (existing) return existing
    const c = await getConversation(id).catch(() => undefined)
    if (c) {
      const s = ensureSession(id, { messages: c.messages, usage: c.usage ?? zeroUsage(), reasoningLevel: c.reasoningLevel })
      reconcileTail(s)
      return s
    }
    return ensureSession(id)
  }

  /** What the session's last answered turn did through its tools, one short line each. */
  function previousToolActions(session: CopilotSession, beforeId: string): string[] {
    const msgs = session.messages.value
    const at = msgs.findIndex((m) => m.id === beforeId)
    for (let i = (at < 0 ? msgs.length : at) - 1; i >= 0; i--) {
      const m = msgs[i]!
      if (m.role !== 'assistant') continue
      return (m.events ?? [])
        .filter((e): e is Extract<CopilotEvent, { type: 'tool' }> => e.type === 'tool' && e.status !== 'running')
        .slice(0, 8)
        .map((e) => `${e.name}${e.status === 'error' ? ' (failed)' : ''} — ${(e.resultText ?? '').replace(/\s+/g, ' ').slice(0, 120)}`)
    }
    return []
  }

  /** The <app_state> readout for a turn, plus any voice actions since the last one and
   *  what the previous turn's tools did. */
  function appStateContext(session?: CopilotSession, userMsgId?: string): string | undefined {
    try {
      const actions = drainVoiceActions()
      const snap = appDeps.snapshot()
      const previous = session && userMsgId ? previousToolActions(session, userMsgId) : []
      return formatAppState({
        ...snap,
        ...(actions.length ? { voiceActions: actions } : {}),
        ...(previous.length ? { previousActions: previous } : {})
      })
    } catch (err) {
      console.warn('[nexow] copilot could not read the app state for this turn', err)
      return undefined
    }
  }

  async function openConversation(id: string) {
    const prev = activeId.value
    copilotTab.value = 'chat'
    if (!getSession(id)) {
      const c = await getConversation(id)
      if (c) {
        const s = ensureSession(id, { messages: c.messages, usage: c.usage ?? zeroUsage(), reasoningLevel: c.reasoningLevel })
        reconcileTail(s)
      } else ensureSession(id)
    }
    activeId.value = id
    openTab(id)
    if (prev && prev !== id) dropSessionIfIdle(prev)
    const s = getSession(id)
    if (s?.reasoningLevel) setReasoning(s.reasoningLevel)
  }

  /**
   * Close a tab. The conversation is NOT deleted — it stays in History and reopens
   * with its transcript — and a turn still in flight keeps running in the background
   * (the header pulse and the History badge report it). Closing the last tab opens a
   * fresh thread so the panel always has somewhere to type.
   */
  function closeThreadTab(id: string): void {
    const wasActive = activeId.value === id
    const next = closeTab(openTabIds.value, id, activeId.value)
    setTabs(next.ids)
    // A never-sent scratch thread has nothing to reopen — drop its empty session too.
    dropSessionIfIdle(id)
    if (!wasActive) return
    if (next.activeId) void openConversation(next.activeId)
    else newChat()
  }

  async function deleteConversationById(id: string) {
    // Deleting a running conversation stops it; flag it so its final persist can't
    // resurrect the row we're about to remove.
    const s = getSession(id)
    if (s) {
      s.discarded = true
      if (s.remoteRunId) void cancelCopilotRun(s.remoteRunId)
      s.controller?.abort()
      s.remoteRunId = null
    } else {
      // Not loaded here but running on the server (another device's turn): stop it too.
      const run = runsState.value[id]
      if (run && isActiveRunStatus(run.status)) void cancelCopilotRun(run.id)
    }
    const wasActive = activeId.value === id
    const next = closeTab(openTabIds.value, id, activeId.value)
    setTabs(next.ids)
    await deleteConversation(id)
    conversations.value = conversations.value.filter((c) => c.id !== id)
    markStopped(id)
    if (!wasActive) return
    if (next.activeId) await openConversation(next.activeId)
    else newChat()
  }

  // ── Widget context-menu entry points (unchanged) ─────────────────────────

  function stageImage(opts: { dataUrl: string, title?: string, fallback?: string }) {
    open()
    addAttachment({ id: copilotUid(), kind: 'image', name: `${slug(opts.title, opts.fallback ?? 'widget')}.png`, mediaType: 'image/png', url: opts.dataUrl, size: Math.round((opts.dataUrl.length * 3) / 4), source: opts.title })
    notify({ level: 'success', title: t('copilot.attachedImage', { name: opts.title || t('copilot.widget') }) })
  }

  async function sendWidgetImage(widget: { id: string, title?: string }) {
    open()
    try {
      const { dataUrl } = await capture.snapshotWidget({ id: widget.id })
      stageImage({ dataUrl, title: widget.title })
    } catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  async function sendWidgetData(widget: { id: string, title?: string }) {
    open()
    try {
      const state = await getWidgetState(widget.id).catch(() => ({}))
      const payload = { widget: { id: widget.id, title: widget.title ?? '' }, state }
      const json = JSON.stringify(payload, null, 2)
      addAttachment({ id: copilotUid(), kind: 'data', name: `${slug(widget.title, 'widget')}.json`, mediaType: 'application/json', url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`, text: json, size: json.length, source: widget.title })
      notify({ level: 'success', title: t('copilot.attachedData', { name: widget.title || t('copilot.widget') }) })
    } catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  /** Re-read Copilot prefs + history after an account switch. */
  async function reloadFromStorage(): Promise<void> {
    if (!import.meta.client) return
    // Runs belong to the account that started them: abort every session and drop the
    // whole registry before rehydrating the incoming account's history. Browser calls
    // too: an approved DM must never go out under the account switched to.
    abortAllBrowserCalls()
    resetSessions()
    pending.value = []
    conversations.value = []
    const savedActive = localStorage.getItem('nexow-copilot-active')
    activeId.value = savedActive || null
    // Tabs are per-account too: the incoming account must not inherit the previous
    // one's strip (its ids would resolve to conversations this account can't read).
    try {
      setTabs(sanitizeTabIds(JSON.parse(localStorage.getItem('nexow-copilot-tabs') ?? '[]')))
    } catch {
      setTabs([])
    }
    hydrated = false
    await hydrate()
  }

  /** The live transcript of ONE conversation, whichever is on screen (Kwami follows
   *  its own thread). Reactive: reads the registry revision and the session's ref. */
  function messagesOf(id: string): CopilotMessage[] {
    return getSession(id)?.messages.value ?? []
  }

  /** Fold a conversation's old turns away when it is nearly full and idle — Kwami calls
   *  it in the quiet after a spoken answer, so the next spoken turn doesn't first wait
   *  on a summary. No-op while a turn runs or below the auto-compact fill. */
  async function compactIfFull(id: string): Promise<void> {
    const s = getSession(id)
    if (!s || runningIds.has(id) || s.controller || s.remoteRunId) return
    if (sessionContextRatio(s) < COPILOT_COMPACT_AUTO) return
    await compactSession(s, { auto: true }).catch(() => 'failed')
  }

  return {
    messagesOf,
    compactIfFull,
    messages,
    status,
    pending,
    isEmpty,
    isStreaming,
    refreshRun: () => useCopilotRuns().refreshNow(),
    anyStreaming,
    isRunning,
    isRemoteRun,
    model,
    copilotPrefs,
    conversations,
    activeId,
    tabs,
    sessionUsage,
    contextTokens,
    contextRatio,
    compactContext,
    open,
    addAttachment,
    removeAttachment,
    clearPending,
    attachFiles,
    send,
    stop,
    stopCrewLane,
    regenerate,
    clearConversation,
    newChat,
    loadConversations,
    openConversation,
    sessionFor,
    closeThreadTab,
    deleteConversationById,
    stageImage,
    sendWidgetImage,
    sendWidgetData,
    hasKey,
    reloadFromStorage
  }
}
