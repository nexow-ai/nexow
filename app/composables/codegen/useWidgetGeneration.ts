// Per-widget codegen lifecycle state, lifted into shared useState (keyed by
// widget id) for the same reason as useWidgetView: the prompt panel is mounted
// with v-if and unmounts the moment the user toggles to the running-widget view.
// If `generating` / `streamedCode` lived in the panel's own refs, switching away
// mid-generation and back would drop the live stream (and the in-flight run would
// finish into an orphaned, unmounted closure). Keying the state by widget id lets
// any panel instance — and WidgetView itself — observe the SAME generation.
//
//   - generating / streamedCode / error: the live streaming preview, so it keeps
//     rendering after a remount instead of resetting to idle.
//   - revision: a counter bumped after a generation (or restore/save) has been
//     PERSISTED to IndexedDB. WidgetView watches it to reload the running code,
//     so the result lands even if the panel that started the run is gone. It is
//     deliberately separate from `generating`, which flips false when streaming
//     ends — a beat before the new version is written.

import type { Ref } from 'vue'
import type { ActivityPhase } from '~/codegen/activity'
// The chat message/action shapes live in the DB module (they're persisted on the
// WidgetRecord and ride the cloud snapshot); re-export so existing importers of
// '~/composables/codegen/useWidgetGeneration' keep working unchanged.
import type { WidgetChatMessage, WidgetChatAction } from '~/widgets/db'
import type { WidgetTurnEvent } from '~/codegen/turnEvents'
import { clearAutoRepair } from '~/widgets/autoRepair'

export type { WidgetChatMessage, WidgetChatAction }

/** One venue-reference read the model performed via get_venue_doc, for the chips. */
export interface WidgetDocRead {
  path: string
  done: boolean
}

/** One web_search the model ran this turn, for the live activity chips. */
export interface WidgetSearch {
  query: string
  done: boolean
}

/** One endpoint probe (probe_url) the model ran this turn, for the live chips. */
export interface WidgetProbe {
  /** The probed URL's host — enough to say "tested api.open-meteo.com". */
  host: string
  done: boolean
  /** The concurrent agent that ran this probe ('verifier'); absent = the builder. */
  agent?: string
}

/** One concurrent build agent's lane (today: the verifier that lints + probes the
 *  written module while the model finishes its prose), for the agent chips. */
export interface WidgetAgentLane {
  id: string
  state: 'working' | 'done' | 'failed'
  /** Endpoints a working verifier is probing. */
  count?: number
  /** Problems a finished verifier found (0 = clean → the build ships as-is). */
  issues?: number
  /** A model subagent's role ('research' | 'review'); absent = the verifier. */
  role?: string
  /** The task a subagent was given (short). */
  title?: string
  tokens?: number
  ms?: number
  summary?: string
}

export interface WidgetGeneration {
  /** True while a generation request is streaming. */
  generating: Ref<boolean>
  /** The generated code as it streams in (for a live preview). */
  streamedCode: Ref<string>
  /** The file `streamedCode` is a live write of (write_file), or '' for the entry module. */
  streamPath: Ref<string>
  /** The last generation error message, or null. */
  error: Ref<string | null>
  /** Bumped once a new active version is persisted; a completion signal. */
  revision: Ref<number>
  /** Coarse "what it's doing now" status, driving the activity feed. */
  phase: Ref<ActivityPhase>
  /** Accumulated summarized reasoning for the current run (live "thinking" text). */
  thinking: Ref<string>
  /** Venue reference docs the model pulled this run (get_venue_doc), for chips. */
  docReads: Ref<WidgetDocRead[]>
  /** Web searches the model ran this run (web_search server tool), for chips. */
  searches: Ref<WidgetSearch[]>
  /** Endpoint probes the model ran this run (probe_url), for chips. */
  probes: Ref<WidgetProbe[]>
  /** Concurrent build agents working this run (the verifier), for the agent lanes. */
  agents: Ref<WidgetAgentLane[]>
  /** When the current turn started (epoch ms), for the status line's elapsed clock. */
  startedAt: Ref<number | null>
  /** The live timeline of the current turn (see ~/codegen/turnEvents) — the transcript
   *  renders the pending message from it; it is copied onto the message at settle. */
  events: Ref<WidgetTurnEvent[]>
  /** Characters of prose streamed so far this turn — the token estimate between usage rows. */
  outputChars: Ref<number>
  /** The creator chat thread for this widget (turn-based, connection-aware). */
  chatMessages: Ref<WidgetChatMessage[]>
  /** The turn currently in flight (its idempotency key), or null.
   *
   *  SHARED for the same reason `generating` is. It used to be a local variable inside
   *  useWidgetChat, i.e. per COMPOSABLE INSTANCE — and a successful build flips the box to
   *  the running-widget view, which unmounts the prompt panel and disposes that instance.
   *  Coming back mid-run gave Stop a null turn id, so it could no longer tell the server the
   *  cancel was deliberate: the route saw a bare stream cancel (indistinguishable from a tab
   *  close), requeued the job, and the sweep re-ran the turn the user had just stopped —
   *  which also re-mirrored the build and locked the composer again. */
  activeTurnId: Ref<string | null>
}

// In-flight generation controllers, keyed by widget id, so a run can be cancelled
// (Stop button) or aborted when the widget is removed. Kept here — alongside the
// rest of the per-widget generation lifecycle — rather than in useWidgetAI so the
// removal path (clearWidgetGeneration) can reach it without an AI instance.
const _controllers = new Map<string, AbortController>()

/** Start an abortable run: cancels any prior in-flight run for this widget and
 *  returns the fresh controller (pass its signal to the transport). */
export function beginWidgetAbort(widgetId: string): AbortController {
  _controllers.get(widgetId)?.abort()
  const controller = new AbortController()
  _controllers.set(widgetId, controller)
  return controller
}

const _idleListeners = new Set<() => void>()
function settled(): void {
  if (_controllers.size) return
  for (const cb of _idleListeners) cb()
}

/** No widget build is running in this tab: a page reload now would cut nothing short. */
export function isWidgetGenerationIdle(): boolean {
  return _controllers.size === 0
}

/** Called each time the last running build of this tab settles; returns the unsubscribe. */
export function onWidgetGenerationsIdle(cb: () => void): () => void {
  _idleListeners.add(cb)
  return () => _idleListeners.delete(cb)
}

/** Clear the stored controller once a run settles (no-op if a newer run replaced it). */
export function endWidgetAbort(widgetId: string, controller: AbortController): void {
  if (_controllers.get(widgetId) === controller) {
    _controllers.delete(widgetId)
    settled()
  }
}

/** Cancel an in-flight run for a widget (Stop button / removal). */
export function abortWidgetGeneration(widgetId: string): void {
  const controller = _controllers.get(widgetId)
  if (controller) {
    controller.abort()
    _controllers.delete(widgetId)
    settled()
  }
}

export function useWidgetGeneration(widgetId: string): WidgetGeneration {
  return {
    generating: useState<boolean>(`nexow-widget-generating-${widgetId}`, () => false),
    streamedCode: useState<string>(`nexow-widget-streamed-${widgetId}`, () => ''),
    streamPath: useState<string>(`nexow-widget-streampath-${widgetId}`, () => ''),
    error: useState<string | null>(`nexow-widget-generror-${widgetId}`, () => null),
    revision: useState<number>(`nexow-widget-revision-${widgetId}`, () => 0),
    phase: useState<ActivityPhase>(`nexow-widget-phase-${widgetId}`, () => 'idle'),
    thinking: useState<string>(`nexow-widget-thinking-${widgetId}`, () => ''),
    docReads: useState<WidgetDocRead[]>(`nexow-widget-docreads-${widgetId}`, () => []),
    searches: useState<WidgetSearch[]>(`nexow-widget-searches-${widgetId}`, () => []),
    probes: useState<WidgetProbe[]>(`nexow-widget-probes-${widgetId}`, () => []),
    agents: useState<WidgetAgentLane[]>(`nexow-widget-agents-${widgetId}`, () => []),
    startedAt: useState<number | null>(`nexow-widget-startedat-${widgetId}`, () => null),
    events: useState<WidgetTurnEvent[]>(`nexow-widget-events-${widgetId}`, () => []),
    outputChars: useState<number>(`nexow-widget-outputchars-${widgetId}`, () => 0),
    chatMessages: useState<WidgetChatMessage[]>(`nexow-widget-chat-${widgetId}`, () => []),
    activeTurnId: useState<string | null>(`nexow-widget-turn-${widgetId}`, () => null)
  }
}

/**
 * Reset a removed widget's generation state so the global useState registry —
 * notably the (potentially large) streamedCode string — doesn't retain entries for
 * widgets that no longer exist across a long authoring session
 * (SCALABILITY_FINDINGS #49). Call on actual removal, not on a view toggle.
 */
export function clearWidgetGeneration(widgetId: string): void {
  // Cancel any in-flight generation so a removed widget's request stops streaming.
  abortWidgetGeneration(widgetId)
  // Drop the auto-repair bookkeeping too — a removed widget must never fire one.
  clearAutoRepair(widgetId)
  const g = useWidgetGeneration(widgetId)
  g.generating.value = false
  g.streamedCode.value = ''
  g.streamPath.value = ''
  g.error.value = null
  g.revision.value = 0
  g.phase.value = 'idle'
  g.thinking.value = ''
  g.docReads.value = []
  g.searches.value = []
  g.probes.value = []
  g.agents.value = []
  g.startedAt.value = null
  g.events.value = []
  g.outputChars.value = 0
  g.chatMessages.value = []
  g.activeTurnId.value = null
}
