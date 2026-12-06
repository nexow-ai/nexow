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
import { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import { drainVoiceActions, useCopilotAppDeps } from '~/composables/copilot/useCopilotAppDeps'
import { abortAllBrowserCalls, abortRunBrowserCalls, useCopilotBrowserCalls } from '~/composables/copilot/useCopilotBrowserCalls'
import { onAppLocked } from '~/composables/account/useAppLock'
import { formatAppState } from '~/copilot/appStateSummary'
import type { AiMode } from '~/composables/codegen/useApiKey'
import { useAiDefaults, useAiModel } from '~/composables/ai/useAiModel'
import { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import { zeroUsage, type TokenUsage } from '~/codegen/usage'
import { useCredits } from '~/composables/account/useCredits'
import { notify } from '~/utils/notify'
import { copilotContextLimit, type CopilotReasoningLevel } from '~/copilot/copilotContract'
import { contextFillRatio, COPILOT_COMPACT_AUTO, estimateContextTokens } from '~/copilot/copilotContext'
import { buildCopilotHistory } from '~/copilot/copilotHistory'
import { stopLocalLane } from '~/crew/crewStops'
import { copilotUid, type CopilotAttachment, type CopilotConversation, type CopilotEvent, type CopilotMessage, type CopilotPart, type CopilotStatus } from '~/copilot/copilotTypes'
import { listConversations, getConversation, deleteConversation } from '~/copilot/copilotDb'
import { closeTab, isTabIdList, sanitizeTabIds, withTab } from '~/copilot/copilotTabs'
import { allSessions, ensureSession, getSession, dropSessionIfIdle, isSessionRunning, runningIds, markStopped, resetSessions, type CopilotSession } from '~/copilot/copilotSessions'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { registerCollectionApplier } from '~/sync/replicator'
import { isActiveRunStatus } from '~/copilot/copilotRun'
import { cancelCopilotRun, stopCopilotRunLane } from '~/copilot/copilotRunClient'
import { onCopilotRunsChange, useCopilotRuns, useCopilotRunState, useCopilotRunsReady } from '~/composables/copilot/useCopilotRuns'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { createConversationPersistence } from '~/copilot/copilotPersistence'
import { createRunMirror } from '~/copilot/copilotRunMirror'
import { baseSystemTokens, createCompaction } from '~/copilot/copilotCompaction'
import { createTurnRunner } from '~/copilot/copilotTurn'

// Re-export the shared types so existing imports (`~/composables/copilot/useCopilot`)
// keep working.
export type { CopilotAttachment, CopilotPart, CopilotMessage, CopilotEvent, CopilotStatus }

let hydrated = false
// One remote-applier registration per tab (the replicator keeps one per collection).
let remoteApplierRegistered = false
// One durable-run mirror listener per tab (see applyMirroredRuns).
let runsListenerRegistered = false
/** Browser calls end with an app lock (registered once per app). */
let lockHookRegistered = false

/** Allow Copilot history to reload after an account switch. */
export function resetCopilotHydration(): void {
  hydrated = false
}

/** Turn a widget/group title into a safe file base name. */
function slug(title: string | undefined, fallback: string): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || fallback
}

/** How a turn is sent. Typed turns pass nothing; a turn spoken to Kwami passes all of it. */
export interface CopilotSendOptions {
  /** Stamped on the user message (a mic badge on its bubble). */
  via?: 'voice'
  /** Model for this turn only (Kwami's quick replies); ignored when not a Copilot model. */
  model?: string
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
  // The Copilot's own pick in the shared selector (follows the account's default).
  const selection = useAiModel('copilot', 'text')
  const aiDefaults = useAiDefaults()
  const mode = computed<AiMode>(() => (selection.isPlatform.value ? 'platform' : 'private'))
  const model = selection.model
  const builder = useBuilderProvider('copilot')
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

  // The conversation's parts live in ~/copilot (persistence, the run mirror, compaction,
  // the turn). They share this composable's state through a context; the function
  // declarations passed below are hoisted, so they exist before these lines run.
  const { schedulePersist, persistSession, requestConversationTitle } = createConversationPersistence({ t, copilotPrefs, conversations })
  const { adoptSettledTurn, reconcileTail, applyMirroredRuns } = createRunMirror({ t, toolDeps, browserCalls, runsState, runsReady, mode, recomputeContext, schedulePersist, persistSession })
  const { compactSession, compactContext } = createCompaction({ t, mode, model, builder, credits, activeId, recomputeContext, schedulePersist, releaseStaleLock, needsAuthGate, buildHistory, sessionContextTokens })
  const runSend = createTurnRunner({ t, toolDeps, browserCalls, mode, model, builder, credits, copilotPrefs, activeId, pending, dashboards, aiDefaults, recomputeContext, schedulePersist, persistSession, requestConversationTitle, releaseStaleLock, needsAuthGate, buildHistory, sessionContextRatio, sessionFor, activeSession, clearPending, appStateContext, adoptSettledTurn, compactSession })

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

  /** Platform mode needs a session; private/BYOK mode needs the user's key (for
   *  Claude, or for the chosen builder provider). */
  function needsAuthGate(): boolean {
    return (mode.value === 'platform' && !auth.isAuthenticated.value)
      || (mode.value === 'private' && !builder.privateReady.value)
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
    /** The selector's v-model ('nexow:<slug>' or '<venue>:<model>'). */
    modelRef: selection.ref,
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
    reloadFromStorage
  }
}
