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

import { computed, effectScope, getCurrentScope, watch, type EffectScope } from 'vue'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import { markWidgetTurnSettled, useWidgetBuildJobs, useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetApiPublishAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { useWidgetChatAttachments } from '~/composables/widgets/useWidgetChatAttachments'
import { messageUsage } from '~/widgets/chatTranscript'
import type { ChatMode } from '~/widgets/chatCommands'
import { addUsage, zeroUsage } from '~/codegen/usage'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { getVersionLogs, getWidgetRecord, setWidgetChat } from '~/widgets/db'
import { isAppVersion } from '~/widgets/apps/tree'
import { backendRunIssueLine, backendRunIssues } from '~/widgets/apps/runIssues'
import type { AppStatusResponse } from '~/widgets/apps/api'
import { loadLocalBuildResume } from '~/widgets/buildResume'
import { autoRepairPrompt, themeRepairPrompt } from '~/widgets/autoRepair'
import { flushWidgetOutbox } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { flushForAck, uid } from '~/widgets/chatHelpers'
import { createChatCompaction } from '~/widgets/chatCompaction'
import { createChatTurnContext } from '~/widgets/chatTurnContext'
import { createChatTurnRunner, type SendOptions } from '~/widgets/chatTurn'
import { createChatQueue } from '~/widgets/chatQueue'

export { widenContextVenues, clearContextVenues } from '~/widgets/chatHelpers'

// The thread's shared-state reconcile lives in ~/composables/widgets/useWidgetThread so
// the replication layer can drive it without instantiating this composable (which also
// pulls in the AI client, connections and prefs).
import { hydrateWidgetThread } from '~/composables/widgets/useWidgetThread'

// The composer's queue, mode and notes live in a leaf module so the widget host can read
// the queue without importing this composable.
import { composerState, type ChatNote, type QueueHold, type QueuedPrompt } from '~/widgets/chatComposerState'
export type { ChatNote, QueueHold, QueuedPrompt }

/**
 * QUEUE KEEPERS: one per widget with prompts waiting, alive until the queue is empty and the
 * builder is idle.
 *
 * Draining used to depend on a panel being open. Each instance with a scope watches the
 * queue, but those are the chat panel, the widget host's repair scope and the Docs tab, and
 * the chat panel is the only one present during a build — and it goes away. A build that
 * finishes on the SERVER lands a new widget's first code through the store, the host flips
 * the widget to its UI (View.vue), the panel unmounts, and the prompt queued behind that
 * build sat there for good: verified live, still waiting minutes after the build was done.
 * The keeper is an instance of this composable in a detached scope of its own, made the
 * moment something is queued, so whichever panels come and go, something drains the queue.
 */
const queueKeepers = new Map<string, EffectScope>()

/** The app context a keeper runs its composable in (the Nuxt app; a stand-in in tests). */
type KeeperApp = { runWithContext: (fn: () => unknown) => unknown }

export function ensureQueueKeeper(id: string, app: KeeperApp | null | undefined): void {
  if (!app || queueKeepers.has(id)) return
  const scope = effectScope(true)
  queueKeepers.set(id, scope)
  scope.run(() => app.runWithContext(() => {
    const keeper = useWidgetChat(() => id)
    const builds = useWidgetBuildState()
    watch(
      () => !keeper.queue.value.length && !keeper.sending.value && !builds.value[id],
      (idle) => {
        if (!idle || queueKeepers.get(id) !== scope) return
        queueKeepers.delete(id)
        queueMicrotask(() => scope.stop())
      }
    )
  }))
}

/** A keeper is holding this widget's queue (tests, diagnostics). */
export function hasQueueKeeper(id: string): boolean {
  return queueKeepers.has(id)
}

export function useWidgetChat(widgetId: () => string) {
  // `thinking` is the live reasoning feed for this widget's run — read here so a turn
  // the user STOPS keeps the reasoning it had gathered, exactly like a settled one.
  // `events` is the live timeline: the Stop path reads the partial prose from it.
  const { chatMessages, generating, activeTurnId, thinking, events: liveEvents } = useWidgetGeneration(widgetId())
  const ai = useWidgetAI(widgetId())
  const versions = useWidgetVersions(widgetId)
  const { prefs } = useWidgetChatPrefs(widgetId)
  const builds = useWidgetBuildState()
  const { providerInfo, connectedVenueDocs, venueBriefs, venueDocs, connections: allConnections, defaultConnectionForVenue } = useConnections()
  // Only a turn that declared an API needs a publisher, and this composable is also created
  // away from a component (see View.vue), so it is built then, in the context captured now.
  const nuxtApp = tryUseNuxtApp()
  const apiAttempts = useWidgetApiPublishAttempts()
  // The codegen model + transport mode this widget's turns run on. useWidgetAI reads
  // the same source internally; the context budget and the summariser need it here.
  const { model: aiModel, mode: aiMode } = useApiKey()
  const attachments = useWidgetChatAttachments(widgetId)

  // Composer state that must outlive any one instance of this composable (it is built
  // by the chat panel, the runtime host's auto-repair scope, the Docs tab, the links
  // rebuild bar and the Copilot's tool deps): a queue of prompts typed mid-turn, the
  // build/plan mode for the next turn, local notes, and whether a send() is running.
  // All per widget, none persisted.
  const { queue, mode, notes, inFlight, editingId, hold, resumedPast } = composerState(widgetId())

  const messages = chatMessages
  // Busy from the moment a turn is sent, not from when the AI layer starts: assembling
  // the context (venue briefs, the repo, recent issues) can take seconds, and a second
  // Enter in that window used to start a parallel turn instead of queueing.
  const sending = computed(() => generating.value || inFlight.value)

  function setMode(next: ChatMode): void {
    mode.value = next
  }
  function note(kind: ChatNote['kind'], text?: string): void {
    notes.value = [...notes.value, { id: uid(), kind, text, at: Date.now() }]
  }
  function clearNotes(): void {
    notes.value = []
  }
  /** Everything this thread has spent so far (every assistant turn's usage). */
  const cost = computed(() => {
    let total = zeroUsage()
    let turns = 0
    for (const m of chatMessages.value) {
      if (m.role !== 'assistant') continue
      const u = messageUsage(m)
      if (!u) continue
      turns++
      total = addUsage(total, u)
    }
    return { turns, usage: total }
  })

  /** The last text block of the live timeline — the partial answer a Stop keeps. */
  function livePartialText(): string {
    const list = liveEvents?.value ?? []
    for (let i = list.length - 1; i >= 0; i--) {
      const ev = list[i]!
      if (ev.type === 'text') return ev.text
    }
    return ''
  }

  /**
   * Tell the server this turn's result is durably persisted on the client, so its build job
   * can settle. Fire-and-forget: if it never lands, the job's lease simply expires and the
   * sweep re-runs the turn — which is safe, because the server's persist is idempotent on
   * turnId and will append nothing.
   *
   * DURABILITY FIRST. `persist()` only ENQUEUES: the docs sit in the outbox for their
   * debounce tier. Acking there marks the job `done`, and the sweep only rescues jobs
   * that are queued or whose lease expired — so a tab that died in that window (closing
   * the app on a phone right after a build, the single most ordinary thing a person
   * does) lost the turn permanently: the server had been told it was safe, and the only
   * copy went with the tab. Flushing first means the ack is only ever sent about
   * something the cloud actually holds; if the flush fails we deliberately DON'T ack and
   * let the lease expire, so the sweep re-runs the turn.
   */
  async function ackTurn(turnId: string, versionId?: string): Promise<void> {
    if (activeTurnId.value === turnId) activeTurnId.value = null
    // RELEASE THE COMPOSER FIRST — before the flush, before the ack, before any of the
    // bookkeeping below, none of which the user is waiting for.
    //
    // The turn's result is committed locally by the time this is called, but its job row
    // stays 'running' until the ack lands (by design: 'done' has to mean "someone durably
    // has this"). `backgroundBuilding` is exactly "a job is mirrored and nothing is
    // streaming" — which is what every finished turn looks like in that window. So a
    // SUCCESSFUL build locked the widget it had just built: for a second or two normally,
    // and indefinitely when the flush below fails and the ack is deliberately skipped.
    //
    // Marking the turn settled (not just clearing the mirror) is what makes the release
    // stick: a refresh landing a moment later would otherwise re-read the same 'running'
    // row and lock it straight back.
    markWidgetTurnSettled(turnId)
    clearBuildMirror()
    try {
      if (isCloudMode() && !(await flushForAck(() => flushWidgetOutbox(widgetId())))) return
    } catch {
      return
    }
    try {
      await $fetch<unknown>('/api/widgets/ack', { method: 'POST', body: { turnId, versionId } })
    } catch {
      // Never surface: the user has their widget, and the fallback is a no-op re-run.
    }
  }

  /** Drop this widget from the local active-jobs mirror immediately. Realtime refresh
   *  will converge; without this, a Failed-to-fetch that left the job "running" keeps
   *  `backgroundBuilding` true and both disables Retry and makes send() a no-op. */
  function clearBuildMirror(): void {
    if (!builds.value[widgetId()]) return
    const next = { ...builds.value }
    delete next[widgetId()]
    builds.value = next
  }

  /**
   * Give the build-job mirror a fair chance to be right before the catch below paints a
   * terminal error card.
   *
   * `builds.value[widgetId()]` is populated by an async Supabase round trip
   * (app-mount, a realtime event, or a device wake — see useWidgetBuildJobs) that is NOT
   * ordered against this catch. A stream that dies right after resuming from background
   * (the stall watchdog's deadline having already elapsed in wall-clock time) can reach
   * here before the mirror has caught up, even though a real durable job exists — and
   * without this, the client used to persist a "network error" stub under the turn's live
   * id, which (before the server-side idempotency fix) could even discard the real result.
   * Best-effort and time-boxed: if the network really is down (the same failure being
   * handled), this must not make the error card itself hang.
   */
  async function refreshBuildMirrorBeforeErrorCard(): Promise<void> {
    if (!isCloudMode() || builds.value[widgetId()]) return
    try {
      const { userId } = useAuth()
      const id = userId.value
      if (!id) return
      await Promise.race([
        useWidgetBuildJobs().refresh(id),
        new Promise((resolve) => setTimeout(resolve, 4000))
      ])
    } catch {
      // Falls through to the existing branches below with whatever the mirror already had.
    }
  }

  /** A detached (server-side) build is running for this widget — started here before
   *  a disconnect, or on another device entirely. */
  const backgroundBuilding = computed(() => !!builds.value[widgetId()] && !generating.value)

  /**
   * This tab's turn handed over to a server-side slice (see BuildContinuesError). Mirror
   * the job at once — the realtime refetch lands a moment later, and until it does the
   * thread must already read "building", not "interrupted" — with the live timeline as
   * its rows, then let the background bubble own the tail and drive the next slice.
   */
  function followContinuedBuild(jobId: string, asstId: string, startedAt: number): void {
    const id = widgetId()
    if (!builds.value[id]) {
      builds.value = {
        ...builds.value,
        [id]: {
          jobId,
          status: 'running',
          phase: 'continuing',
          updatedAt: Date.now(),
          createdAt: startedAt,
          events: liveEvents?.value?.length ? liveEvents.value.slice() : undefined
        }
      }
    }
    chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId)
    persist()
    void hydrateWidgetThread(id)
    useWidgetBuildJobs().drive(id, jobId)
  }

  function patch(id: string, changes: Partial<(typeof chatMessages.value)[number]>): void {
    chatMessages.value = chatMessages.value.map((m) => (m.id === id ? { ...m, ...changes } : m))
  }

  /**
   * What is currently WRONG with this widget, for the next turn's context: the lint findings
   * from the most recent build, plus the runtime errors its sandbox has reported since.
   *
   * Both halves were dead ends. Lint issues were computed in send() and discarded (the
   * message got `error: true` and nothing else). Runtime errors reached the Logs tab and
   * stopped there — nothing ever read them back, and in cloud mode they didn't even survive a
   * reload. So the agent could not see its own broken output: the user had to notice the red
   * chip, open the tab, and retype the error into chat from memory. buildRepairPrompt existed
   * but was wired only to the deprecated one-shot path, never to chat — the path everyone uses.
   */
  async function recentIssues(activeVersionId: string | null): Promise<string[]> {
    const out: string[] = []
    // The newest build turn's lint findings.
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      const m = chatMessages.value[i]!
      if (m.builtVersion) {
        if (m.issues?.length) out.push(...m.issues)
        break
      }
    }
    // The backend's own runtime failures since it was deployed. The build only ever loads a
    // backend, so a route that throws on every call reached nobody (see ~/widgets/apps/runIssues).
    if (isCloudMode()) {
      try {
        const record = await getWidgetRecord(widgetId())
        const active = record?.versions.find((v) => v.id === record.activeVersionId) ?? null
        const lineageId = record?.lineage?.id
        if (lineageId && isAppVersion(active)) {
          const { own } = await $fetch<AppStatusResponse>('/api/widgets/apps/status', { query: { lineageId } })
          if (own) out.push(...backendRunIssues(own.runs, own.deployed_at).map(backendRunIssueLine))
        }
      } catch {
        // Diagnostics are a bonus; never block a build on reading them.
      }
    }
    // Runtime errors the sandbox reported while running the CURRENT version. Readable here
    // only because logs are now durable in cloud mode too — they used to live in a
    // tab-memory Map, so this would have been empty after any reload.
    if (activeVersionId) {
      try {
        const lines = await getVersionLogs(activeVersionId, 50)
        for (const l of lines) {
          if (l.level !== 'error') continue
          const text = l.message.trim()
          if (text && !out.includes(text)) out.push(text)
        }
      } catch {
        // Diagnostics are a bonus; never block a build on reading them.
      }
    }
    return out.slice(0, 8)
  }

  /** Persist the settled thread (recorded actions + reasoning + version links) onto
   *  the widget record so it survives reloads and rides the cloud snapshot. Only the
   *  in-flight transients (`pending`/`pendingSince`) are dropped; `retryable` is kept,
   *  because it is what lets the UI still offer Retry on a failed turn after a reload.
   *
   *  `replace: true` marks a persist whose intent is to REMOVE messages (reset, edit,
   *  retry, Stop-retract): in cloud mode those prune the stored per-message docs.
   *  Every other persist merges, so a turn another device appended while this tab's
   *  copy was stale can never be deleted by an ordinary settle. */
  function persist(opts?: { replace?: boolean }): void {
    // TOTAL BY CONTRACT. persist() is called from send()'s catch and finally — the two
    // places whose whole job is to resolve a turn that already went wrong — and once
    // from between appending the `pending: true` placeholder and the try that guards it.
    // A throw from any of those (a synchronous one from setWidgetChat, an exotic message
    // that won't spread) would either replace the real error or strand the placeholder
    // forever, which is the failure this function exists to prevent, not cause.
    try {
      const durable = chatMessages.value
        .filter((m) => !m.pending)
        .map((m) => {
          const copy = { ...m }
          delete copy.pending
          delete copy.pendingSince
          return copy
        })
      void setWidgetChat(widgetId(), durable, opts).catch(() => {
        // setWidgetChat already surfaces storage failures; keep fire-and-forget
        // persistence from becoming an unhandled promise rejection in the console.
      })
    } catch (err) {
      console.warn('[nexow] widget chat persist failed — the thread stays in memory', err)
    }
  }

  /**
   * Hydrate the thread from the store — and RECONCILE when it's already in memory.
   * A background build finishing (or another device settling a turn) rewrites the
   * persisted record while this tab holds a stale copy; adopting the stored thread
   * whenever its settled turns differ keeps every device converged. Idempotent and
   * cheap — callers ping it freely (mount, job transitions, store-change pings).
   *
   * The reconcile itself lives in useWidgetThread, because the replication layer has
   * to be able to run it for a widget whose chat panel is not mounted.
   */
  async function hydrate(): Promise<void> {
    await hydrateWidgetThread(widgetId())
  }

  // The chat's parts live in ~/widgets (compaction, turn context, the turn, the queue).
  // They share this composable's state through a context; the function declarations
  // passed below are hoisted, so they exist before these lines run.
  const {
    asPriorTurn, threadContextRatio, contextTokens, contextLimit, contextRatio, compacting, compactThread, compactContext, abortCompaction
  } = createChatCompaction({ widgetId, chatMessages, generating, builds, aiModel, aiMode, persist })
  const { turnContext, prewarm, publishBuiltApi } = createChatTurnContext({ widgetId, generating, ai, versions, prefs, builds, providerInfo, connectedVenueDocs, venueBriefs, venueDocs, allConnections, defaultConnectionForVenue, nuxtApp, apiAttempts, aiModel, aiMode })
  const runTurn = createChatTurnRunner({ widgetId, chatMessages, generating, activeTurnId, thinking, liveEvents, ai, versions, prefs, builds, aiModel, aiMode, attachments, mode, ackTurn, followContinuedBuild, livePartialText, patch, persist, recentIssues, refreshBuildMirrorBeforeErrorCard, asPriorTurn, threadContextRatio, compactThread, turnContext, publishBuiltApi })
  const { enqueue, dequeue, beginEditQueued, endEditQueued, takeQueue, resumeQueue, drainQueue } = createChatQueue({ widgetId, chatMessages, generating, prefs, builds, nuxtApp, attachments, queue, inFlight, editingId, hold, resumedPast, send, ensureQueueKeeper, compacting })

  /** Run one turn. One at a time per widget, across every instance of this composable;
   *  a prompt queued behind it goes out once it has fully settled. */
  async function send(text: string, opts?: SendOptions): Promise<{ builtVersion: boolean } | null> {
    if (inFlight.value) return null
    inFlight.value = true
    try {
      return await runTurn(text, opts)
    } finally {
      inFlight.value = false
      // A prompt typed while this turn ran goes out now that the composer is free. Here,
      // after the flag clears: from inside the turn, the queued send would be refused
      // by the very turn it waited for, after being taken off the queue.
      drainQueue()
    }
  }

  /**
   * Stop whatever is holding this widget's composer — and make the release VISIBLE.
   *
   * Stop used to mean only "abort the in-flight fetch", which left the two other things
   * that disable the composer untouched:
   *
   *  - the mirrored build job. `send()` no-ops while `builds[widgetId]` is set, and the
   *    only things that ever cleared it were a realtime event, a resubscribe or a device
   *    wake. A job stranded 'running' (an ack that never landed because the outbox flush
   *    failed, a worker that died between phase updates) therefore locked the widget with
   *    no in-flight request to abort — so the old Stop was a no-op precisely in the case
   *    the user needed it. Clearing the local mirror here releases the lock immediately;
   *    realtime converges it back if a build really is still running elsewhere.
   *  - the turn id. Naming the turn is what tells the server the cancel was DELIBERATE
   *    (otherwise the route requeues it and the sweep re-runs it). After a remount the
   *    live id is now read from shared state, and failing that from the last user turn —
   *    which is how a build started on another device, or before a reload, can be named
   *    at all.
   */
  function stop(): QueuedPrompt[] {
    // The queue is taken BEFORE the abort, so the settling turn's drain finds nothing
    // and nothing fires after an interrupt; the caller puts the texts back in the draft.
    const returned = takeQueue()
    let turnId = activeTurnId.value
    if (!turnId) {
      for (let i = chatMessages.value.length - 1; i >= 0; i--) {
        const m = chatMessages.value[i]!
        if (m.role === 'user' && m.turnId) { turnId = m.turnId; break }
      }
    }
    activeTurnId.value = null
    // A fold is a turn too: it holds the composer and spends tokens, so Stop has to
    // reach it. Harmless when nothing is folding.
    abortCompaction()
    // Make the release STICK. Clearing the mirror alone lasted until the next refresh: the
    // row is still 'running' until the cancel lands — and if the disconnect beat it, it was
    // parked for its next slice, which this very tab then claimed and drove. The build
    // came straight back, as if Stop had done nothing. A settled turn's row neither locks
    // the composer nor gets driven here (Retry un-settles it — see resume()).
    if (turnId) markWidgetTurnSettled(turnId)
    ai.abort(turnId ?? undefined)
    // A continued build this tab is driving: the cancel above is what makes it final (the
    // slice reads it), and dropping the stream stops the slice now.
    useWidgetBuildJobs().stopDriving(widgetId())
    clearBuildMirror()
    return returned
  }

  /** Retry the last turn (after a transient failure): drop the failed assistant
   *  reply and its user message, then resend that message so a fresh turn runs. */
  async function retry(): Promise<{ builtVersion: boolean } | null> {
    if (sending.value) return null
    // Walk back to the most recent user message (the turn that failed is last).
    let idx = -1
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      if (chatMessages.value[i]!.role === 'user') { idx = i; break }
    }
    if (idx < 0) return null
    const userMsg = chatMessages.value[idx]!
    const text = userMsg.content
    // CONTINUE, NEVER START OVER. A platform build keeps everything it did on its job — the
    // conversation so far, every file written, the timeline, the error — and Retry picks it
    // up from there (the server parks it from its checkpoint; this tab drives it). Retry used
    // to drop all of that and send the request again from nothing: after an hour-long build,
    // the whole hour, paid for twice. Only when there is nothing to continue (a BYOK turn, a
    // row long gone, no network) does it fall through to sending the request again.
    // A job still running for the turn (`active`) is followed, not cancelled and paid again.
    if (userMsg.turnId && aiMode.value === 'platform') {
      inFlight.value = true
      let resumed = false
      try {
        resumed = await useWidgetBuildJobs().resume(widgetId(), userMsg.turnId)
      } catch {
        resumed = false
      } finally {
        inFlight.value = false
      }
      if (resumed) {
        // The failed card leaves the thread: the resumed turn's timeline starts from its rows
        // (error included) and ends in the answer. The prompt stays where it was.
        chatMessages.value = chatMessages.value.slice(0, idx + 1)
        persist({ replace: true })
        void hydrateWidgetThread(widgetId())
        return null
      }
    }
    // A turn on the user's OWN key ran its loop in this tab, which saved its work on this
    // device after every round (see ~/widgets/buildResume): continue from that.
    if (userMsg.turnId && aiMode.value === 'private') {
      const saved = await loadLocalBuildResume(widgetId(), userMsg.turnId)
      if (saved) {
        chatMessages.value = chatMessages.value.slice(0, idx)
        persist({ replace: true })
        return send(text, { resume: saved, ...(userMsg.auto ? { auto: true } : {}), ...(userMsg.via ? { via: userMsg.via } : {}) })
      }
    }
    // A Failed-to-fetch (or interrupted) turn can leave the durable job "running".
    // Cancel it and clear the local mirror BEFORE send(), which otherwise no-ops
    // while `builds[widgetId]` is set — that was the "Retry does nothing" bug.
    if (userMsg.turnId) ai.abort(userMsg.turnId)
    clearBuildMirror()
    // Remove that user message and everything after it (the failed assistant bubble);
    // send() re-appends a clean pair.
    chatMessages.value = chatMessages.value.slice(0, idx)
    persist({ replace: true })
    // A retried Copilot prompt is still the Copilot's.
    return send(text, userMsg.via ? { via: userMsg.via } : undefined)
  }

  /** Clear the conversation thread (fresh start), including the persisted copy. */
  function reset(): void {
    chatMessages.value = []
    notes.value = []
    clearContextVenues(widgetId())
    persist({ replace: true })
  }

  /** Pull the last typed user prompt back into the composer: drop that message and
   *  everything after it so the user can edit and resend. App-sent auto-repair
   *  turns are skipped — editing those would only re-queue a system prompt. */
  function editLastPrompt(): string | null {
    if (sending.value) return null
    let idx = -1
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      const m = chatMessages.value[i]!
      if (m.role === 'user' && !m.auto) { idx = i; break }
    }
    if (idx < 0) return null
    const text = chatMessages.value[idx]!.content
    chatMessages.value = chatMessages.value.slice(0, idx)
    persist({ replace: true })
    return text
  }

  /**
   * UNDO FROM A MESSAGE: remove the user's message at `messageId` and everything after it
   * from the thread, and put the widget back on the version it had BEFORE that turn (the
   * newest version an earlier answer built). Versions the undone turns made stay in the
   * history rail — nothing is destroyed, the running copy just goes back. Returns the
   * message's text so the caller can offer it for editing or send it again, or null when
   * it can't be done now (a turn is running, or the message isn't there).
   */
  async function rewindTo(messageId: string): Promise<{ text: string, restored: boolean } | null> {
    if (sending.value || generating.value) return null
    const idx = chatMessages.value.findIndex((m) => m.id === messageId && m.role === 'user')
    if (idx < 0) return null
    const text = chatMessages.value[idx]!.content
    let previous: string | undefined
    for (let i = idx - 1; i >= 0; i--) {
      const v = chatMessages.value[i]!.versionId
      if (v) { previous = v; break }
    }
    // A stopped/failed turn leaves a job row behind: make sure none can come back.
    for (let i = idx; i < chatMessages.value.length; i++) {
      const turnId = chatMessages.value[i]!.turnId
      if (turnId) markWidgetTurnSettled(turnId)
    }
    clearBuildMirror()
    chatMessages.value = chatMessages.value.slice(0, idx)
    persist({ replace: true })
    let restored = false
    if (previous && previous !== versions.record.value?.activeVersionId) {
      restored = await versions.restore(previous).catch(() => false)
    }
    return { text, restored }
  }

  /**
   * One automatic repair turn for a runtime crash in a just-built version. The
   * caller (the runtime host, via claimAutoRepair) has already established the
   * entitlement; this just phrases the turn and sends it flagged `auto`, and
   * send()'s own guards (busy composer, background build, compiled copy) make an
   * ambiguous moment a silent no-op — the claim is forfeited, never retried.
   */
  async function autoRepair(errorMessage: string): Promise<void> {
    await send(autoRepairPrompt(errorMessage), { auto: true })
  }
  /** The same single automatic turn, for an off-theme render (View's live audit). */
  async function autoRepairTheme(findings: readonly string[]): Promise<void> {
    await send(themeRepairPrompt(findings), { auto: true })
  }

  // THE QUEUE DRAINS ITSELF: whichever of the things holding the builder clears last (the
  // streamed turn, a send's setup, a background build on the server, a fold, a pause, an
  // open edit) sends what is waiting — see drainQueue. Only an instance with a scope that
  // will dispose it watches (the chat panel, the widget host's repair scope, the Docs tab);
  // the Copilot's scope-less instances still drain from send()'s finally, and the builder
  // reservation in drainQueue keeps two watchers from sending the same prompt.
  if (getCurrentScope()) {
    watch(
      () => [
        queue.value.length,
        generating.value,
        inFlight.value,
        Boolean(builds.value[widgetId()]),
        compacting.value,
        hold.value,
        editingId.value,
        prefs.value.queueMode
      ],
      () => drainQueue(),
      { immediate: true }
    )
  }

  return {
    messages,
    send,
    prewarm,
    autoRepair,
    autoRepairTheme,
    retry,
    editLastPrompt,
    rewindTo,
    hydrate,
    sending,
    backgroundBuilding,
    stop,
    reset,
    // Composer state shared across every instance of this widget's chat.
    queue,
    enqueue,
    dequeue,
    takeQueue,
    beginEditQueued,
    endEditQueued,
    editingQueuedId: editingId,
    queueHold: hold,
    resumeQueue,
    mode,
    setMode,
    notes,
    note,
    clearNotes,
    cost,
    // How full the next request is, and the fold that empties it.
    contextTokens,
    contextLimit,
    contextRatio,
    compacting,
    compactContext,
    // Version read/actions the chat panel surfaces (compact history + restore), plus
    // the first-prompt/auto-title hooks — all from the one shared versions instance.
    record: versions.record,
    history: versions.history,
    activeVersion: versions.activeVersion,
    // What the EDITOR is reading, shared with the Wires and Code tabs through
    // useWidgetVersionPick — the rail moves it, the other tabs follow it.
    selectedVersion: versions.selectedVersion,
    latestVersion: versions.latestVersion,
    select: versions.select,
    isFirstPrompt: versions.isFirstPrompt,
    refresh: versions.refresh,
    restore: versions.restore,
    generateTitle: versions.generateTitle,
    generateName: versions.generateName,
    error: ai.error
  }
}
