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

import { computed, effectScope, getCurrentInstance, getCurrentScope, ref, watch, type EffectScope } from 'vue'
import { notify } from '~/utils/notify'
import { useWidgetAI, sanitizeCode } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import { markWidgetTurnSettled, useWidgetBuildJobs, useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { useConnections } from '~/composables/connections/useConnections'
import { useWidgetApi } from '~/composables/widgets/useWidgetApi'
import { useWidgetApiPublishAttempts, type WidgetApiPublishAttempt } from '~/composables/widgets/useWidgetDeployAttempts'
import {
  attachmentBlocks,
  saveAttachmentsToWidget,
  toChatAttachment,
  useWidgetChatAttachments
} from '~/composables/widgets/useWidgetChatAttachments'
import { messageUsage } from '~/widgets/chatTranscript'
import type { ChatMode } from '~/widgets/chatCommands'
import { addUsage, zeroUsage } from '~/codegen/usage'
import {
  aiFailureDetail,
  AiStreamInterruptedError,
  AiUnavailableError,
  AuthRequiredError,
  BuildContinuesError,
  CodegenOutputTruncatedError,
  InsufficientCreditsError
} from '~/codegen/credits'
import { totalTokens, usageForAnswerDisplay } from '~/codegen/usage'
import {
  buildChatTurnParts,
  parseAssistantOptions,
  lintWidgetCode,
  WIDGET_CHAT_SYSTEM
} from '~/codegen/widgetPrompt'
import {
  CONTEXT_COMPACT_AUTO,
  contextFillRatio,
  estimateContextTokens,
  estimateTokens,
  planCompaction
} from '~/codegen/aiContext'
import { turnModel, widgetContextLimit } from '~/codegen/config'
import { summarizeWidgetChat } from '~/composables/codegen/useAnthropicStream'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { recordUsage } from '~/composables/account/useUsage'
import { getVenue } from '~/connections/connectionCatalog'
import {
  findPublicApiByPin,
  isPublicApiPin,
  loadPublicApiDirectory,
  publicApiPinNote,
  type PublicApi
} from '~/connections/publicApiDirectory'
import { isUrlPin, urlPinNote, urlPinUrl } from '~/connections/urlPin'
import { getVersionLogs, setWidgetApiSpec, setWidgetChat, type WidgetChatAuthor, type WidgetChatMessage } from '~/widgets/db'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { sanitizeTree } from '~/codegen/sanitize'
import { hasLocalBuildResume, loadLocalBuildResume, type LocalBuildResume } from '~/widgets/buildResume'
import { autoRepairPrompt, themeRepairPrompt } from '~/widgets/autoRepair'
import { flushOutbox } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { widgetCollabId } from '~/sync/collabRouting'
import { claimCollabBuild, releaseCollabBuild } from '~/sync/collabClaim'

let _uidCounter = 0
function uid(): string {
  const c: { randomUUID?: () => string } | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  return c?.randomUUID ? c.randomUUID() : `m-${Date.now()}-${++_uidCounter}`
}

/**
 * Who is speaking, for a turn's immutable attribution stamp.
 *
 * Denormalized for the same reason WidgetVersionProvenance is: usernames are
 * user-settable, so resolving the author by joining live would rewrite the record of who
 * said what every time someone renamed themselves. This records the name as it was when
 * the turn was sent. Returns undefined outside a Nuxt context, in privacy mode, or when
 * signed out — there is simply nobody to attribute to.
 */
function authorStamp(): WidgetChatAuthor | undefined {
  try {
    const { userId, profile } = useAuth()
    const author: WidgetChatAuthor = {}
    if (userId.value) author.id = userId.value
    if (profile.value?.username) author.username = profile.value.username
    if (profile.value?.avatar_url) author.avatarUrl = profile.value.avatar_url
    return author.id || author.username ? author : undefined
  } catch {
    return undefined
  }
}

/**
 * Instance-safe, failure-proof translator (the useWebEmbedAccess pattern).
 *
 * This composable is built from a component in the app but from bare harnesses in the
 * tests, where vue-i18n's useI18n() throws — and a missing i18n context must never be
 * the reason a refusal goes back to being silent, which is the whole point of the copy
 * it fetches. Falls back to the English string.
 */
function translate(key: string, fallback: string): string {
  try {
    const t = getCurrentInstance()
      ? useI18n({ useScope: 'global' }).t
      : (useNuxtApp().$i18n as { t: (k: string) => string }).t
    const out = t(key)
    return out && out !== key ? out : fallback
  } catch {
    return fallback
  }
}

/**
 * The venues a conversation has drawn on so far, per widget — grow-only.
 *
 * Lives at module scope for the same reason the settled-turn set in useWidgetBuildJobs
 * does: it is per-widget knowledge that has to outlive any one component instance, and
 * it holds nothing but venue ids. Deliberately NOT persisted — a reload starts the
 * conversation's cached prefix over anyway (an ephemeral cache entry is long gone), so
 * there is nothing for stored state to protect.
 */
/** Ceiling on the transcript handed to the summariser, in chars — matched to the
 *  route's own cap (FIELD_CAPS.code). A thread long enough to exceed it keeps its most
 *  recent half: the tail is what the summary most needs to be accurate about. */
const SUMMARY_TRANSCRIPT_CHARS = 200_000

const _contextVenues = new Map<string, string[]>()

/** Widen this widget's venue set with whatever this turn matched, and return the union
 *  in a STABLE order — the same ids in a different order are different bytes, and
 *  different bytes are a cache miss. */
export function widenContextVenues(widgetId: string, matched: string[]): string[] {
  const merged = [...new Set([...(_contextVenues.get(widgetId) ?? []), ...matched])].sort()
  _contextVenues.set(widgetId, merged)
  return merged
}

/** Forget a widget's accumulated venues — a reset starts the conversation over, so the
 *  context it had widened into should go with it. */
export function clearContextVenues(widgetId: string): void {
  _contextVenues.delete(widgetId)
}

/**
 * Name what the user pinned, for the turn's "attached connections" line.
 *
 * Two kinds share one list: catalog VENUES (named by the catalog) and single entries
 * of the keyless Public APIs directory, pinned as `public_apis:<slug>`, or a bare URL
 * the user added for this widget, pinned as `url:<https url>` (see ~/connections/urlPin).
 * The directory is a lazily imported 150KB JSON, so it is only read when such an id is
 * actually present — a conversation pinned to venues alone never pays for it. An entry
 * that has since left the directory degrades to its slug rather than dropping the pin.
 */
async function resolvePinned(ids: string[]): Promise<{ id: string; name: string }[]> {
  const apiPins = ids.filter(isPublicApiPin)
  let apis: PublicApi[] = []
  if (apiPins.length) {
    try {
      apis = (await loadPublicApiDirectory()).apis
    } catch {
      /* named by slug below */
    }
  }
  return ids.map((id) => {
    // A pinned URL carries its own record — nothing to look up, and the note names the
    // one call that works inside the sandbox.
    if (isUrlPin(id)) return { id, name: urlPinNote(urlPinUrl(id)) }
    if (!isPublicApiPin(id)) return { id, name: getVenue(id)?.name ?? id }
    const api = findPublicApiByPin(apis, id)
    // Gone from the directory: name it by the slug half of `<slug>@<docs-host>` rather
    // than dropping a pin the user can still see in the composer.
    return { id, name: api ? publicApiPinNote(api) : id.slice(id.indexOf(':') + 1).split('@')[0]! }
  })
}

// The thread's shared-state reconcile lives in ~/composables/widgets/useWidgetThread so
// the replication layer can drive it without instantiating this composable (which also
// pulls in the AI client, connections and prefs).
import { hydrateWidgetThread } from '~/composables/widgets/useWidgetThread'

// The composer's queue, mode and notes live in a leaf module so the widget host can read
// the queue without importing this composable.
import { composerState, type ChatNote, type QueueHold, type QueuedPrompt } from '~/widgets/chatComposerState'
import type { TeamMode } from '~/codegen/teamMode'
export type { ChatNote, QueueHold, QueuedPrompt }

/** What a turn may be sent with, beyond its text. */
interface SendOptions {
  auto?: boolean
  /** Sent by the Copilot on the user's behalf (stamped on the user turn). */
  via?: 'copilot'
  plan?: boolean
  mentionedFiles?: string[]
  resume?: LocalBuildResume
  /** The turn is the user's queue sent as ONE parallel turn: how many requests it holds. */
  batch?: number
  /** Overrides the Turbo button for this turn (a parallel queue always runs as a team). */
  team?: TeamMode
  /** The turn reached the thread (its user message is on screen). A send that resolves
   *  without calling this was refused before it began. */
  onStarted?: () => void
}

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
  /** The owner's connections, as the publish planner reads them (see PublicApiSection). */
  const publishConnections = () => Object.values(allConnections.value).map((c) => ({
    id: c.id,
    venueId: c.venueId,
    label: c.label,
    isDefault: defaultConnectionForVenue(c.venueId)?.id === c.id
  }))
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

  function enqueue(item: Omit<QueuedPrompt, 'id' | 'at'>): QueuedPrompt {
    const q: QueuedPrompt = { id: uid(), at: Date.now(), ...item }
    queue.value = [...queue.value, q]
    ensureQueueKeeper(widgetId(), nuxtApp)
    return q
  }
  function dequeue(id: string): void {
    queue.value = queue.value.filter((q) => q.id !== id)
    if (editingId.value === id) editingId.value = null
    if (!queue.value.length) hold.value = null
  }
  /** Edit a queued prompt in place. While it is open the drain waits for it (in Parallel
   *  mode, for the whole queue, which goes out together). */
  function beginEditQueued(id: string): void {
    if (queue.value.some((q) => q.id === id)) editingId.value = id
  }
  /** Save an edit (`text`) or cancel it (no text). Emptied = removed from the queue. */
  function endEditQueued(id: string, text?: string): void {
    if (editingId.value === id) editingId.value = null
    if (text === undefined) return
    const next = text.trim()
    if (!next) {
      dequeue(id)
      return
    }
    queue.value = queue.value.map((q) => (q.id === id ? { ...q, text: next } : q))
  }
  /** Empty the queue and hand its items back (Stop returns them to the composer). */
  function takeQueue(): QueuedPrompt[] {
    const items = queue.value
    queue.value = []
    editingId.value = null
    hold.value = null
    return items
  }
  /** Carry on after a pause (see QueueHold): past the failed reply, if that was the cause. */
  function resumeQueue(): void {
    if (hold.value?.reason === 'failed') resumedPast.value = lastFailedReplyId()
    hold.value = null
    drainQueue()
  }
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

  /** The last reply, when it is a settled failure (an error card): the queue does not run
   *  past it on its own. */
  function lastFailedReplyId(): string | null {
    for (let i = chatMessages.value.length - 1; i >= 0; i--) {
      const m = chatMessages.value[i]!
      if (m.role !== 'assistant') continue
      return m.error && !m.pending ? m.id : null
    }
    return null
  }

  /**
   * Send what is queued, once the builder is free.
   *
   * THE QUEUE USED TO STALL FOR GOOD. This only ran from send()'s finally, and only if the
   * builder was free at that very moment — so a turn that handed over to a background build
   * (any long build does) or settled while the AI layer still read `generating` left its
   * queue stranded: nothing ever looked at it again. It is now also driven by a watcher on
   * everything that holds the builder (see the end of this composable), so whichever of
   * those clears last sends the next prompt.
   *
   * 'sequential' sends the next prompt as its own turn; 'parallel' sends the WHOLE queue as
   * one turn that a team of agents works at the same time (queuedBatchAddendum). Either way
   * the builder is RESERVED here, synchronously, so a second drain in the same tick (another
   * instance's watcher) finds it busy instead of taking a prompt that would then be refused.
   */
  function drainQueue(): void {
    // A pause for a failed reply ends by itself once a later turn (one the user sent by
    // hand, or a Retry) has succeeded: the reason to wait is gone.
    if (hold.value?.reason === 'failed' && !lastFailedReplyId()) hold.value = null
    if (!queue.value.length || hold.value) return
    if (generating.value || inFlight.value || builds.value[widgetId()] || compacting.value) return
    // The turn before the queue failed: the prompts behind it usually build on it, so they
    // wait for the user (Resume) instead of failing one after another.
    const failed = lastFailedReplyId()
    if (failed && failed !== resumedPast.value) {
      hold.value = { reason: 'failed', at: Date.now() }
      return
    }
    const parallel = prefs.value.queueMode === 'parallel' && queue.value.length > 1
    let batch: QueuedPrompt[]
    if (parallel) {
      if (editingId.value) return
      batch = queue.value.slice()
    } else {
      const next = queue.value[0]!
      if (next.id === editingId.value) return
      batch = [next]
    }
    const taken = new Set(batch.map((q) => q.id))
    queue.value = queue.value.filter((q) => !taken.has(q.id))
    inFlight.value = true
    // On a microtask, so a settling turn's own finally has fully unwound first.
    queueMicrotask(() => {
      inFlight.value = false
      void sendQueued(batch)
    })
  }

  async function sendQueued(batch: QueuedPrompt[]): Promise<void> {
    const one = batch.length === 1 ? batch[0]! : null
    const files = batch.flatMap((q) => q.attachments ?? [])
    const stagedBefore = attachments.staged.value.slice()
    if (files.length) attachments.restage(files)
    const mentioned = [...new Set(batch.flatMap((q) => q.mentionedFiles ?? []))]
    let started = false
    try {
      await send(one ? one.text : batch.map((q, i) => `${i + 1}. ${q.text}`).join('\n\n'), {
        plan: batch.every((q) => q.plan),
        mentionedFiles: mentioned.length ? mentioned : undefined,
        // A parallel queue IS a team turn: that is what Parallel means.
        ...(one ? {} : { batch: batch.length, team: 'turbo' as const }),
        onStarted: () => { started = true }
      })
    } finally {
      if (!started) {
        // Refused before it reached the thread (a compiled copy, someone else building a
        // shared screen, Stop during a fold): nothing is lost. The prompts go back to the
        // front of the queue, the composer gets its own files back, and the queue waits.
        if (files.length) attachments.restage(stagedBefore)
        queue.value = [...batch, ...queue.value]
        // Refused only because something else took the builder first (another device's
        // build, a fold): no pause — the watcher sends it as soon as that is over.
        const taken = generating.value || inFlight.value || !!builds.value[widgetId()] || compacting.value
        if (!taken) hold.value = { reason: 'refused', at: Date.now() }
      }
    }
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
      if (isCloudMode() && !(await flushOutbox())) return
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

  // ── Context accounting + compaction ──────────────────────────────────────
  //
  // Every turn re-sends the whole thread, so a long build conversation pays for its own
  // history on each question — on top of the ~32k of capability cards and the entire
  // current module that ride along regardless.

  /** How a stored message goes onto the wire. A compaction summary IS the history it
   *  replaced, so it is tagged rather than sent as something the user asked for. */
  function asPriorTurn(m: WidgetChatMessage): { role: 'user' | 'assistant', content: string } {
    return m.summary
      ? { role: 'user', content: `<conversation_summary>\n${m.content}\n</conversation_summary>` }
      : { role: m.role, content: m.content }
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

  /** What a compaction attempt did. 'aborted' is distinct from 'failed' because the
   *  caller has to honour Stop — see the auto-fold call site in send(). */
  type CompactOutcome = 'compacted' | 'skipped' | 'failed' | 'aborted'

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

  /** Send one user message: append the turn, stream the assistant reply, and — if the
   *  model built the widget — persist it as a new version. Resolves to whether a new
   *  version was written (so the host can react, e.g. auto-title on the first build). */
  /**
   * The context a turn about `text` is built from: the pinned connections, the current
   * tree, the capability cards with briefs, and the reference-doc index. Shared by send()
   * and prewarm(), so the stable block a pre-warm caches is the one the turn then sends.
   */
  async function turnContext(text: string) {
    const pinnedIds = prefs.value.venueIds
    // A pinned id is a venue OR one entry of the keyless Public APIs directory
    // (`public_apis:<slug>`, see publicApiDirectory). A directory entry has no venue
    // record, so without this it reached the model as a bare slug — the picker let
    // the user name the API and the prompt then said nothing about it. Resolving it
    // hands over what the directory actually knows: what it serves and where its
    // documentation is.
    const pinned = await resolvePinned(pinnedIds)
    let currentCode = ''
    let currentFiles: WidgetFile[] = []
    let providersWithBriefs: ReturnType<typeof providerInfo> = []
    let docIndex: ReturnType<typeof connectedVenueDocs> = []
    try {
      await versions.refresh()
      currentCode = versions.activeVersion.value?.code ?? ''
      // The tree the model edits. A legacy widget reads as one index.js, so the prompt
      // and the tools describe the same repo either way.
      currentFiles = versionFiles(versions.activeVersion.value)
      // WHICH VENUES THIS CONVERSATION IS ABOUT — accumulated, not recomputed.
      //
      // The relevance match runs over the user's message AND the current module, both
      // of which change every turn, so the matched set moves for reasons that have
      // nothing to do with what the user connected: it moves the first time a widget
      // HAS any code at all (turn 1 matches against an empty string, turn 2 against a
      // module), and again whenever the wording shifts. Those venues' briefs and doc
      // index are the bulk of the cacheable prefix, so recomputing them per turn threw
      // the cache away on exactly the turns it was meant to serve — and a miss here is
      // not neutral, it re-WRITES ~112KB at 1.25x to build an entry the next turn will
      // miss just as badly.
      //
      // Unioning instead makes the set grow-only: it still picks up a venue the moment
      // the conversation needs one (nothing is withheld from the model), but it never
      // drops one just because this turn's phrasing stopped mentioning it. So the
      // prefix changes when the conversation genuinely widens — once, and then holds —
      // instead of on every turn.
      // Every file, not the entry: a `provider:` named only in lib/data.js has to pull
      // that venue's brief and docs exactly as one in index.js does.
      const relevantTo = `${text}\n${scannableCode(versions.activeVersion.value)}`
      const venueIds = widenContextVenues(widgetId(), [
        ...connectedVenueDocs(relevantTo).map((d) => d.id),
        ...pinnedIds
      ])
      const providers = providerInfo()
      const briefs = await venueBriefs(venueIds)
      const briefById = new Map(briefs.map((b) => [b.id, b.brief]))
      providersWithBriefs = providers.map((p) => (briefById.has(p.id) ? { ...p, brief: briefById.get(p.id) } : p))
      docIndex = venueDocs(venueIds)
    } catch (err) {
      // Keep whatever we did get. providerInfo() is synchronous and cheap, so retry
      // it alone — losing the capability cards would make the model forget every
      // connection the user has.
      console.warn('[nexow] widget chat context assembly failed — building without venue docs', err)
      try {
        providersWithBriefs = providerInfo()
      } catch {
        providersWithBriefs = []
      }
    }

    return { pinned, currentCode, currentFiles, providersWithBriefs, docIndex }
  }

  /**
   * Pre-warm the prompt cache for the turn the user is typing.
   *
   * The first turn of a session — or the first after a pause longer than the 5-minute
   * prompt cache — reprocesses its whole ~60k-token prefix before the first token
   * (measured 7.1 s, against ~1 s warm), which is most of the "it takes forever to start"
   * wait. The composer calls this while the user types; it caches the exact prefix the
   * turn will send, so by the time they press send the turn starts warm.
   *
   * At most once per prefix per cache lifetime. A pre-warm the user follows with a send
   * costs nothing extra (the turn reads the entry instead of writing it); one they
   * abandon costs that one cache write.
   */
  const PREWARM_TTL_MS = 4 * 60_000
  let warmed: { key: string; at: number } | null = null
  async function prewarm(draft: string): Promise<void> {
    const t = draft.trim()
    // Nothing to warm yet; a turn already running (its own rounds keep the cache warm);
    // or a shared screen, where the host pays for turns and a guest's draft must not.
    if (t.length < 3 || generating.value || builds.value[widgetId()] || widgetCollabId(widgetId())) return
    try {
      const ctx = await turnContext(t)
      const { stable } = buildChatTurnParts({
        text: t,
        previousCode: ctx.currentCode,
        previousFiles: ctx.currentFiles,
        providers: ctx.providersWithBriefs,
        docIndex: ctx.docIndex,
        pinned: ctx.pinned
      })
      const p = prefs.value
      // Everything the cached prefix depends on: transport, model, thinking/effort, tools.
      const key = [aiMode.value, aiModel.value, p.reasoningLevel, p.webSearch, stable].join('\u0000')
      if (warmed?.key === key && Date.now() - warmed.at < PREWARM_TTL_MS) return
      // Claimed BEFORE the call and kept on failure: a 402 or an outage must not be
      // retried on every keystroke. The turn then simply starts cold, as it did before.
      warmed = { key, at: Date.now() }
      const usage = await ai.prewarm({
        stable,
        fast: p.reasoningLevel === 'fast',
        deepThink: p.reasoningLevel === 'deep',
        webSearch: p.webSearch
      })
      if (usage && totalTokens(usage) > 0) {
        const { billingModel } = turnModel(aiModel.value)
        void recordUsage({ kind: 'widget', mode: aiMode.value, model: billingModel, widgetId: widgetId(), label: 'warm build cache', usage })
      }
    } catch {
      /* best-effort: nothing breaks without a warm cache */
    }
  }

  /**
   * Put the API this turn declared online. Never for a guest on someone else's screen or a
   * local-only widget, and it never fails the turn: what it could not do is on the result card,
   * with the reason and a button.
   */
  async function publishBuiltApi(saved: Promise<void>): Promise<void> {
    const id = widgetId()
    if (!isCloudMode() || widgetCollabId(id)) return
    const set = (attempt: WidgetApiPublishAttempt) => { apiAttempts.value = { ...apiAttempts.value, [id]: attempt } }
    set({ state: 'publishing' })
    try {
      await saved
      await flushOutbox().catch(() => false)
      const widgetApi = await (nuxtApp ? nuxtApp.runWithContext(() => useWidgetApi(widgetId)) : useWidgetApi(widgetId))
      await widgetApi.load()
      const out = await widgetApi.publish(publishConnections(), { hold: true })
      if (out.ok) set({ state: 'published', held: out.held })
      else set({ state: 'refused', issues: out.issues.map((i) => (i.at ? `${i.at}: ${i.message}` : i.message)) })
    } catch (err) {
      set({ state: 'refused', issues: [err instanceof Error ? err.message : String(err)] })
    }
  }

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

  async function runTurn(text: string, opts?: SendOptions): Promise<{ builtVersion: boolean } | null> {
    const t = text.trim()
    // One turn at a time — including a detached background build for this widget.
    if (!t || generating.value || builds.value[widgetId()]) return null
    // A COMPILED copy cannot be iterated on: there is no build history for the agent to
    // work from and no source its author agreed to hand over. Refused before the request
    // is billed, not after — a turn that can never commit its result must not be paid for.
    //
    // The refresh is tolerated, not required. It reads storage, so on a flaky phone it
    // can reject — and rejecting HERE, before a single message is on screen, meant the
    // user tapped Send and absolutely nothing happened: no bubble, no error, no spinner,
    // just a composer that had eaten their text. The read-only gate below then runs on
    // whatever the panel already has, which is the record it is currently rendering.
    try {
      await versions.refresh()
    } catch (err) {
      console.warn('[nexow] widget chat could not refresh versions — sending against the loaded record', err)
    }
    // SAY SO. This refusal is permanent for this widget (a compiled copy never becomes
    // editable), and returning silently made the composer look broken: the text vanished,
    // no bubble appeared, and nothing on screen explained why. The caller restores the
    // draft; this says what happened.
    if (versions.readOnly.value) {
      notify({
        level: 'warn',
        source: 'widgets',
        title: translate('widget.chat.readOnlyTitle', 'This widget cannot be edited'),
        description: translate(
          'widget.chat.readOnlyBody',
          'It is a compiled copy — duplicate it to build on top of it.'
        )
      })
      return null
    }

    // ONE BUILD AT A TIME PER WIDGET, ACROSS COLLABORATORS.
    //
    // Two concurrent builds both append a version (harmless — versions are
    // append-only) but both then set `activeVersionId` on the widget head, which
    // is last-writer-wins on a single field. One person's build silently loses
    // its active pointer AFTER both of them spent credits. So a shared screen
    // takes a short, expiring claim first; the loser's message still lands as a
    // chat turn (it is part of the conversation either way) but launches no
    // build, and is told who is working.
    // NEARLY FULL: fold the old turns away BEFORE this question is appended, so the
    // summary card lands above it in the transcript rather than between the user and the
    // answer. Single-shot and tolerated — a fold that fails or is declined just means
    // this turn goes out on the full history, which still works.
    if (threadContextRatio() >= CONTEXT_COMPACT_AUTO) {
      const outcome = await compactThread({ auto: true }).catch((): CompactOutcome => 'failed')
      // Stop pressed during the fold cancels the SEND too: there is no bubble yet, so
      // carrying on would run the very turn the user just cancelled. The caller restores
      // the draft on a null return, exactly as for the other refusals above.
      if (outcome === 'aborted') return null
    }

    const collabSession = widgetCollabId(widgetId())
    if (collabSession) {
      const claim = await claimCollabBuild(collabSession, widgetId())
      if (!claim.won) {
        notify({
          level: 'info',
          source: 'widgets',
          title: translate('collab.canvas.turnBusy', 'Someone else is building this widget.')
        })
        return null
      }
    }

    // The files staged on the composer ride THIS turn. They stay staged until the
    // turn settles cleanly, so a failed/interrupted build can be retried with the
    // same screenshot instead of silently losing it (the bytes only live here).
    const staged = attachments.staged.value.slice()
    // This turn's IDEMPOTENCY KEY. Stamped on both messages and sent to the server so:
    //  * Stop can cancel the turn by key (the client never learns the job id), instead of
    //    the server guessing from a stream cancel that it shares with tab-close;
    //  * a server-side rescue can recognize a turn it already persisted, instead of
    //    appending a duplicate version and a duplicate reply and charging twice.
    const turnId = uid()
    // WHO and WHEN, stamped at send time and never rewritten. A thread stops being
    // single-author the moment the widget is published and someone else iterates on it,
    // and a transcript that cannot say who spoke credits the whole conversation to
    // whoever forked it last. Absent when signed out / in privacy mode — honest, because
    // there is no account to attribute the turn to.
    const author = authorStamp()
    const sentAt = Date.now()
    const userMsg = {
      id: uid(),
      role: 'user' as const,
      content: t,
      at: sentAt,
      ...(author ? { author } : {}),
      turnId,
      // An app-sent turn (runtime auto-repair) is flagged so the transcript renders
      // it as a system chip, never as something the user typed.
      ...(opts?.auto ? { auto: true } : {}),
      ...(opts?.via ? { via: opts.via } : {}),
      ...(staged.length ? { attachments: staged.map(toChatAttachment) } : {})
    }
    // If this reply matches a quick-reply on the last unanswered ask, stamp the
    // pick onto that assistant turn so the choice stays checked in the transcript.
    const prior = chatMessages.value
    let stamped: typeof prior = prior
    for (let i = prior.length - 1; i >= 0; i--) {
      const m = prior[i]!
      if (m.role !== 'assistant' || !m.options?.length || m.selectedOption) continue
      if (m.options.includes(t)) {
        stamped = prior.map((msg, idx) => (idx === i ? { ...msg, selectedOption: t } : msg))
      }
      break
    }
    const asstId = uid()
    chatMessages.value = [
      ...stamped,
      userMsg,
      // pendingSince stamps when this turn took ownership of the thread, so hydrate()
      // can tell a live turn from a bubble abandoned by a crashed/unmounted one.
      // The assistant turn carries the same author: it records whose session (and whose
      // spend) produced this build, which is what a remixed thread needs in order to show
      // who was driving each stretch of the conversation.
      {
        id: asstId,
        role: 'assistant',
        content: '',
        at: sentAt,
        ...(author ? { author } : {}),
        turnId,
        pending: true,
        pendingSince: Date.now()
      }
    ]
    // The live turn, so stop() can tell the server this Stop was deliberate. Shared
    // state, so it survives this panel unmounting mid-build (see WidgetGeneration).
    activeTurnId.value = turnId
    opts?.onStarted?.()
    // Persist the user turn NOW (persist drops the pending placeholder): if the
    // tab/device dies mid-build, the conversation survives the reload — hydrate()
    // then offers an "interrupted, retry" card instead of a blank widget.
    persist()

    // Wall-clock for THIS turn: what the user actually waits, so the cost of turning
    // reasoning on is visible next to the tokens it spent.
    const startedAt = Date.now()
    // The prose streamed so far — what is on screen when the user reaches for Stop.
    // A local string, not a per-chunk patch of the messages array (which re-rendered the
    // whole thread per token); the transcript paints the live turn from the timeline.
    let partialText = ''
    // Whether the request actually left. The catch below reads a settled-but-error-free
    // AI layer as "the user pressed Stop" and retracts the turn — true only once a turn
    // is in flight. Before that the same state means the turn died while being ASSEMBLED,
    // and retracting the user's message for it would delete what they typed.
    let started = false
    /**
     * What a turn that FAILED keeps: the timeline it streamed (prose, reasoning, every tool
     * row and agent log — the AI layer settles it on the way out) and its reasoning. Error
     * cards used to be painted over all of it with `content: ''`, so a build that worked for
     * an hour and then hit an upstream error showed nothing but the error. Only once the turn
     * STARTED: before that, the live state still holds the previous turn. `resumable`: a
     * platform turn's work is also saved on its job, and Retry continues it.
     */
    const kept = (): Partial<WidgetChatMessage> => {
      if (!started) return {}
      const events = liveEvents?.value?.length ? liveEvents.value.slice() : undefined
      return {
        ...(events ? { events } : {}),
        ...(thinking.value.trim() ? { thinking: thinking.value } : {}),
        ...(aiMode.value === 'platform' || hasLocalBuildResume(turnId) ? { resumable: true } : {})
      }
    }

    // EVERYTHING from here to the end of the turn is inside the try, because everything
    // here can throw and the `pending: true` placeholder appended above is already on
    // screen. A throw that escapes send() strands it forever: the composer looks idle
    // (`sending` is false), and hydrate() then refuses to touch the thread for the rest
    // of the session ("a real local pending turn owns the thread"), so no ping, remote
    // update or background build can ever repair the panel — only a reload. The context
    // block below had already been pulled in for exactly this reason; buildChatTurn,
    // recentIssues and attachmentBlocks were still outside it.
    try {
      // Build the model context exactly like one-shot generation: capability cards for
      // every venue + authoritative briefs and reference-doc index for the venues this
      // message (and the current code) plausibly targets. Only the CURRENT user turn
      // carries this heavy context; earlier turns replay as plain text.
      //
      // This whole block used to run OUTSIDE the try below, so a failure here escaped
      // send() and left the `pending: true` placeholder appended above stranded
      // forever: the composer looked idle (`sending` is false), and hydrate() then
      // refused to touch the thread for the rest of the session ("a real local pending
      // turn owns the thread"), so no ping or remote update could repair the panel.
      // connectedVenueBriefs reaches a lazy import.meta.glob chunk, which rejects when
      // offline or after a redeploy (stale chunk hash) — i.e. this is routine.
      // Context is an OPTIMIZATION, never a precondition: degrade to none and build.
      //
      // On top of the automatic match, the venues the user PINNED from the composer's
      // connections picker are always included — that pick is an explicit instruction,
      // and it is the only way a keyless venue (no stored credential, so invisible to
      // the connected-venue scan) can contribute its docs at all.
      // Attached files a widget can HOLD (images, video, PDF, Word, Excel) join its own
      // files FIRST, so the base the turn reads below already has their pointers: the
      // build can show them (ctx.embed.file) and its commit keeps them. A file that can't
      // be stored still reaches the model as before.
      let turnFiles = staged
      if (staged.some((a) => a.file && !a.assetPath)) {
        const { saved, failed } = await saveAttachmentsToWidget(widgetId(), staged)
        turnFiles = saved
        if (saved.some((a) => a.assetPath)) {
          const byId = new Map(saved.map((a) => [a.id, a]))
          chatMessages.value = chatMessages.value.map((m) => (m.id === userMsg.id && m.attachments
            ? { ...m, attachments: m.attachments.map((x) => (byId.get(x.id)?.assetPath ? { ...x, assetPath: byId.get(x.id)!.assetPath } : x)) }
            : m))
          // Re-staged with their paths, so a retry of this turn doesn't save them again.
          attachments.restage(saved)
        }
        if (failed.length) {
          notify({ level: 'warn', source: 'widgets', title: translate('files.chat.notSaved', 'Some files could not be kept in the widget — the AI still sees them.') })
        }
      }
      const { pinned, currentCode, currentFiles, providersWithBriefs, docIndex } = await turnContext(t)

      // Prior turns (plain text) + the current user turn (built with context). Skip the
      // still-streaming placeholder and the current user turn (it becomes `latest`).
      const priorTurns = chatMessages.value
        .filter((m) => m.id !== userMsg.id && m.id !== asstId && !m.pending && m.content)
        .map((m) => asPriorTurn(m))
      // SELF-REPAIR CONTEXT. What went wrong with the code currently running: the lint
      // findings from the last build plus any runtime errors the sandbox reported. Both were
      // previously dead ends — lint issues were computed and discarded, and console/runtime
      // errors went only to the Logs tab, which nothing ever read back. So a broken widget
      // stayed broken unless the user noticed the red chip, opened the tab, and RETYPED the
      // error into chat from memory. Handing it to the model is the difference between an
      // agent that can fix its own output and one that cannot see it.
      // Plan mode is an intent for THIS turn: explicit from a queued prompt, else the
      // composer's current mode. The prompt carries its instruction and the loop refuses
      // the write tools, so both must read the same flag.
      const plan = opts?.plan ?? (opts?.auto ? false : mode.value === 'plan')
      const { stable, volatile } = buildChatTurnParts({
        text: t,
        previousCode: currentCode,
        previousFiles: currentFiles,
        providers: providersWithBriefs,
        docIndex,
        pinned,
        knownIssues: await recentIssues(versions.activeVersion.value?.id ?? null),
        // Built here for both transports: the route only builds the turn itself for a
        // `turn` body (mobile), and a BYOK turn never reaches it.
        plan,
        mentionedFiles: opts?.mentionedFiles,
        batch: opts?.batch
      })
      // Attachments turn the current turn into a content-block list (media first, then
      // the built text). Earlier turns replay as plain text — their bytes are gone by
      // design, and the model already answered with them in view.
      const blocks = attachmentBlocks(turnFiles)
      const latest = {
        role: 'user' as const,
        content: blocks.length ? [...blocks, { type: 'text', text: volatile }] : volatile
      }
      // THE STABLE CONTEXT LEADS THE CONVERSATION, AND ITS POSITION IS THE WHOLE POINT.
      //
      // `stable` — capability cards, venue briefs, the reference-doc index — is ~112KB of
      // a ~131KB turn and is byte-identical from one turn to the next, so it is the one
      // part worth caching. It used to be concatenated onto the front of the CURRENT
      // user turn, which put it behind every prior turn in the prefix. Prompt caching is
      // a prefix match, so each new turn pushed it to a different offset and its entry
      // could never be read back: measured against the live API, that shape re-WROTE the
      // whole block every turn and read none of it — worse than not caching at all,
      // because a write bills at 1.25x input to produce an entry nothing will ever hit.
      //
      // Hoisting it to a fixed leading message pins the prefix. Everything that varies —
      // prior turns, staged media, the current code, the request — lands after the
      // breakpoint, so turn 2 onward reads the block at ~0.1x instead of rewriting it.
      // Measured end to end: 17,674 -> 2,909 effective input units per turn.
      const built = [
        { role: 'user' as const, content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
        ...priorTurns,
        latest
      ]
      // A CONTINUED BYOK turn (Retry on saved work, see ~/widgets/buildResume) is sent as the
      // exact request it was the first time: its saved rounds continue THAT conversation.
      const apiMessages = (opts?.resume?.apiMessages as typeof built | undefined) ?? built

      // THE MEASUREMENT. `apiMessages` is the request, so its size is not an estimate of
      // the context — it is the context, known exactly here and nowhere else. Stamped on
      // the assistant turn below so the meter survives a reload: the leading block is
      // assembled from async venue briefs and cannot be rebuilt just to redraw a badge.
      const promptTokens = estimateContextTokens(apiMessages)

      // Stop pressed while the context was assembling: there is no request to abort yet,
      // so stop() only released the turn id. Don't send it: retract the empty turn as a
      // Stop on an empty reply would (the caller hands the prompt back to the composer).
      if (activeTurnId.value !== turnId) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        persist({ replace: true })
        return null
      }

      started = true
      let specSaved: Promise<void> | null = null
      // TURBO = A TEAM. Read once per turn: off runs ONE agent step by step, on lets the
      // builder run up to 20 agents at once (~/codegen/teamMode). An app-sent repair is a
      // small fix and always runs solo; a parallel queue always runs as a team.
      const team: TeamMode = opts?.team ?? (opts?.auto ? 'solo' : prefs.value.team ? 'turbo' : 'solo')
      const { billingModel } = turnModel(aiModel.value)
      const { text: reply, code, files, usage, thinking, actions, events } = await ai.chat({
        apiMessages,
        previousFiles: currentFiles,
        docIndex,
        // The BYOK verifier lints against the same capability cards this turn's
        // context was built from (platform mode lints server-side, provider-less).
        providers: providersWithBriefs,
        // Platform mode records a durable build job under this widget: a disconnect
        // mid-build requeues the turn server-side instead of losing it.
        userText: t,
        turnId,
        // The dial maps onto the AI layer's two flags: fast skips extended thinking,
        // deep raises the output effort, balanced is thinking at the model's default.
        fast: prefs.value.reasoningLevel === 'fast',
        deepThink: prefs.value.reasoningLevel === 'deep',
        webSearch: prefs.value.webSearch,
        team,
        // The loop's write refusal and the job record; the prompt half is built above.
        plan,
        mentionedFiles: opts?.mentionedFiles,
        ...(opts?.resume ? { resume: opts.resume } : {}),
        // No per-chunk `content` patch: the transcript renders the pending message from
        // the live timeline (useWidgetGeneration.events); replacing the whole messages
        // array per token was the costliest thing on the page during a build.
        onText: (full) => { partialText = full },
        // The model declared the widget's HTTP API: saved, and published once the turn has
        // committed (publishBuiltApi), holding what reads through the owner's connections.
        onApiSpec: (spec) => { specSaved = setWidgetApiSpec(widgetId(), spec) }
      })
      // NOTHING came back — no prose, no code. That is not an answer, it is a turn that
      // never happened, and settling it as a normal one is what made the builder "just
      // break": a blank assistant bubble with a duration under it, no error, no Retry,
      // and a composer that looked perfectly idle. The platform transport now raises
      // this itself, but private/BYOK mode streams straight from the SDK where a dropped
      // connection can still resolve an empty turn, so the check belongs here too. The
      // staged attachments deliberately stay staged (see `staged` above) so Retry
      // resends the same screenshot.
      if (!code && !reply.trim()) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, emptyReply: true, ...kept(), ...(events?.length ? { events } : {}) })
        persist()
        return null
      }
      // The model has seen the staged files — release them so the next turn starts
      // clean. A failed turn deliberately skips this (see `staged` above).
      if (staged.length) attachments.clear()
      const { content, options } = parseAssistantOptions(reply)
      // Store the recorded actions + reasoning on the message so the transcript of
      // what the agent DID (recognized connectors, web searches) survives — not just
      // the live feed. Empty arrays/strings are dropped to keep the record lean.
      patch(asstId, {
        content: content || reply,
        options,
        pending: false,
        actions: actions.length ? actions : undefined,
        thinking: thinking.trim() || undefined,
        events: events?.length ? events : undefined,
        usage: usageForAnswerDisplay(usage && totalTokens(usage) > 0 ? usage : null, content || reply),
        durationMs: Date.now() - startedAt,
        promptTokens
      })

      if (code) {
        // A tree is committed as `files`, and commitFields takes the entry from THERE —
        // so the sanitizer has to run over the tree, or a cleaned `code` string changed
        // nothing that was stored. Lint sees the very tree that is committed: the red
        // chip and the stored code can never disagree, and the cross-file import check
        // (the one that catches a missing lib/x.js) finally has the files to look at.
        const tree = files?.length ? sanitizeTree(files) : null
        const clean = tree ? entryCode({ files: tree }) : sanitizeCode(code)
        // Surface a soft warning if the build references an unknown provider or won't
        // parse; the version is still saved (the user can ask for a fix in the next
        // turn) — chat doesn't run the one-shot repair pass.
        // Always lint a TREE — a single-file build is a one-entry tree — so the cross-file
        // import check runs even before a helper module exists. An entry that imports
        // './lib/x.js' one turn before that file is written is exactly the state the
        // "there is no lib/x.js in this widget" report comes from.
        const issues = lintWidgetCode(clean, providersWithBriefs, tree ?? [{ path: ENTRY_PATH, code: clean }])
        // `auto` rides into the version mark so a version built by an auto-repair
        // turn can never trigger another one (autoRepair.ts refuses the chain).
        await versions.commitGeneratedCode({ prompt: t, code: clean, files: tree, usage, deployBackend: true, auto: opts?.auto, model: billingModel })
        // The just-committed version is now active — link the message to it (short id
        // + timestamp + click-to-render) and stamp the build time onto the message so
        // it survives even if that version is later pruned from history.
        const built = versions.activeVersion.value
        patch(asstId, {
          builtVersion: true,
          versionId: built?.id,
          // The commit's own name survives the copy that re-mints `versionId`.
          commitId: built?.provenance?.commitId,
          builtAt: built?.createdAt,
          error: issues.length > 0,
          // Carry the actual findings, not just a red flag. They were computed and discarded
          // before, so a widget with no render() export or a blocked fetch() shipped as a red
          // bubble saying "I built your chart!" with the diagnosis nowhere — the user could not
          // see it and the next turn was never told.
          issues: issues.length ? issues : undefined
        })
        persist()
        // Second phase of the durable handoff: the result is now committed HERE, so the
        // job may finally be called done. The server deliberately no longer marks it done
        // when the stream closes — at that moment the only copy was still in this browser,
        // and a 'done' job is one the sweep will never rescue. ackTurn awaits the flush
        // for the same reason: "committed here" has to mean the cloud has it, not that
        // it is sitting in a debounce window this tab might not outlive.
        void ackTurn(turnId, built?.id)
        if (specSaved) void publishBuiltApi(specSaved)
        return { builtVersion: true }
      }
      persist()
      // An ASK turn (a clarifying question, no code) is a completed turn too: it is
      // persisted, so nothing needs rescuing.
      void ackTurn(turnId)
      if (specSaved) void publishBuiltApi(specSaved)
      return { builtVersion: false }
    } catch (e) {
      // A LONG BUILD handed over to its next slice. Not an error and not an answer: the
      // turn goes on server-side from its checkpoint, and from here on the server owns its
      // outcome (it persists the finished turn; replication delivers it). Follow the job —
      // the background bubble paints its timeline, and this tab drives the next slice so the
      // agents' rows keep moving without waiting for the sweep.
      if (e instanceof BuildContinuesError) {
        followContinuedBuild(e.jobId, asstId, startedAt)
        if (staged.length) attachments.clear()
        return null
      }
      // A user cancel (Stop) is not an error: drop the empty placeholder and the user
      // turn so the thread doesn't strand a blank bubble. The user turn was already
      // persisted at send time — retract it from the stored copy too. Gated on the turn
      // having actually STARTED: an assembly failure leaves the AI layer idle and
      // error-free too, and reading that as a cancel would silently delete what the
      // user typed instead of offering them a Retry.
      if (started && generating.value === false && ai.error.value == null) {
        // …unless the model had already said something. Stop is pressed BECAUSE there is
        // an answer on screen — often a long one, sometimes the only one the user wanted
        // — and deleting it (along with the prompt that produced it) is the app taking
        // away what the user just read. Keep the partial reply, mark it stopped so the
        // transcript stays honest about why it ends mid-sentence, and keep the reasoning
        // gathered so far. An empty placeholder still goes, prompt and all: there is
        // nothing to keep and a blank bubble is worse than no bubble.
        const partial = partialText || livePartialText() || (chatMessages.value.find((m) => m.id === asstId)?.content ?? '')
        // A BUILD's work is its timeline (tool rows, files written, reasoning), and a
        // build often has no prose at all until it finishes: judging "is there anything
        // to keep" by the reply text alone wiped a stopped build — every step it had
        // shown, and the prompt — as if it were an empty bubble. Anything the user
        // could see on screen stays.
        const keptEvents = liveEvents?.value?.length ? liveEvents.value.slice() : undefined
        const keptThinking = thinking.value.trim() || undefined
        if (partial.trim() || keptEvents || keptThinking) {
          patch(asstId, {
            content: partial,
            pending: false,
            stopped: true,
            retryable: true,
            thinking: keptThinking,
            events: keptEvents,
            durationMs: Date.now() - startedAt
          })
          persist()
          return null
        }
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        persist({ replace: true })
        return null
      }
      if (e instanceof AuthRequiredError) {
        patch(asstId, { content: '', pending: false, error: true, authRequired: true })
        persist()
        return null
      }
      // Out of Nexow credits. Every other surface that spends them (Copilot, Agents,
      // Bots) has said so for a while; the widget builder was the one that did not, so
      // this landed in the generic branch below and came back as "Couldn't reach the AI —
      // check your connection". That is wrong twice over: the connection was fine, and the
      // one thing the user could actually do about it (top up, or switch to their own key)
      // was never mentioned. Retryable, because a top-up in another tab is all it takes.
      if (e instanceof InsufficientCreditsError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, needCredits: true, ...kept() })
        persist()
        return null
      }
      // The AI provider is down / out of funds / rate-limiting. Nothing was charged and
      // there's nothing for the user to fix, so show the "service unavailable" card
      // (retryable) rather than relaying the provider's misleading billing wording.
      if (e instanceof AiUnavailableError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, aiUnavailable: true, ...kept() })
        persist()
        return null
      }
      // The model ran past its output cap with code in flight, so the half-written
      // module was thrown away instead of committed. This is the ONE error here that is
      // deliberately NOT retryable: retry() re-sends the same request against the same
      // cap and truncates at the same point, so a Retry button would only spend the turn
      // again to reach the identical card. The copy asks for a smaller change instead.
      if (e instanceof CodegenOutputTruncatedError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: false, truncated: true, ...kept() })
        persist()
        return null
      }
      // Disconnect while a durable job is still active: the turn is NOT dead — drop the
      // pending assistant so the background-build bubble can own the tail. Painting a
      // "Failed to fetch" card here used to disable Retry for as long as the job mirror
      // stayed set (send/retry both no-op while `builds[widgetId]` is truthy).
      await refreshBuildMirrorBeforeErrorCard()
      if (builds.value[widgetId()]) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId)
        persist()
        return null
      }
      // The stream ended before the model said anything and no background build owns
      // the turn. Say that plainly instead of relaying 'ai_stream_interrupted': the user
      // did nothing wrong, nothing was charged, and Retry is the whole answer.
      if (e instanceof AiStreamInterruptedError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, emptyReply: true, ...kept() })
        persist()
        return null
      }
      // Anything else is flagged retryable so the UI offers Retry instead of a dead end.
      // Content stays empty (never the raw exception text, e.g. "Failed to fetch"). A
      // network drop gets the card's generic "check your connection" copy; any other
      // failure carries what it said (a server 400/413/500 message, the SDK's own
      // sentence) — relaying none of it is what made every server-side failure read as
      // the user's connection.
      const errorDetail = aiFailureDetail(e) || undefined
      patch(asstId, { content: '', pending: false, error: true, retryable: true, errorDetail, ...kept() })
      persist()
      return null
    } finally {
      // Last-resort settle. Every branch above already resolves this turn's bubble,
      // but a throw from anywhere unforeseen (or a future edit) must not be able to
      // leave `pending: true` behind: a stranded placeholder makes hydrate() treat
      // the thread as locally owned forever, so the panel can never be repaired by a
      // reload-free path. Keyed on the message still being pending right now, so it
      // cannot clobber the success or error patches.
      // This turn is no longer in flight, whatever happened to it. Cleared here (not just
      // in ackTurn) so a Stop pressed AFTER a failed turn can't cancel an unrelated job.
      if (activeTurnId.value === turnId) activeTurnId.value = null
      // Hand the build claim back on EVERY terminal path, including a throw. The
      // lease expires on its own, but two minutes of a widget nobody can prompt
      // because someone's turn errored is two minutes of it looking broken.
      if (collabSession) void releaseCollabBuild(collabSession, widgetId())
      if (chatMessages.value.some((m) => m.id === asstId && m.pending)) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, ...kept() })
        persist()
      }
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
    compactController?.abort()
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
