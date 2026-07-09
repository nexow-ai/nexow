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

/** One venue-reference read the model performed via get_venue_doc, for the chips. */
export interface WidgetDocRead {
  path: string
  done: boolean
}

/** One turn in the widget creator's chat thread. Shared per widget id so the thread
 *  survives the prompt panel unmounting (view toggle) mid-conversation. */
export interface WidgetChatMessage {
  id: string
  role: 'user' | 'assistant'
  /** The visible text (assistant prose or the user's message; code lives in versions). */
  content: string
  /** Quick-reply suggestions parsed from a trailing "Options:" line. */
  options?: string[]
  /** This assistant turn called write_widget and produced a new saved version. */
  builtVersion?: boolean
  /** True while the assistant reply is still streaming. */
  pending?: boolean
  /** True when this turn ended in an error (shown in an error style). */
  error?: boolean
  /** Platform mode without a session — show the sign-in / add-key gate instead of text. */
  authRequired?: boolean
}

export interface WidgetGeneration {
  /** True while a generation request is streaming. */
  generating: Ref<boolean>
  /** The generated code as it streams in (for a live preview). */
  streamedCode: Ref<string>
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
  /** The creator chat thread for this widget (turn-based, connection-aware). */
  chatMessages: Ref<WidgetChatMessage[]>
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

/** Clear the stored controller once a run settles (no-op if a newer run replaced it). */
export function endWidgetAbort(widgetId: string, controller: AbortController): void {
  if (_controllers.get(widgetId) === controller) _controllers.delete(widgetId)
}

/** Cancel an in-flight run for a widget (Stop button / removal). */
export function abortWidgetGeneration(widgetId: string): void {
  const controller = _controllers.get(widgetId)
  if (controller) {
    controller.abort()
    _controllers.delete(widgetId)
  }
}

export function useWidgetGeneration(widgetId: string): WidgetGeneration {
  return {
    generating: useState<boolean>(`nexow-widget-generating-${widgetId}`, () => false),
    streamedCode: useState<string>(`nexow-widget-streamed-${widgetId}`, () => ''),
    error: useState<string | null>(`nexow-widget-generror-${widgetId}`, () => null),
    revision: useState<number>(`nexow-widget-revision-${widgetId}`, () => 0),
    phase: useState<ActivityPhase>(`nexow-widget-phase-${widgetId}`, () => 'idle'),
    thinking: useState<string>(`nexow-widget-thinking-${widgetId}`, () => ''),
    docReads: useState<WidgetDocRead[]>(`nexow-widget-docreads-${widgetId}`, () => []),
    chatMessages: useState<WidgetChatMessage[]>(`nexow-widget-chat-${widgetId}`, () => [])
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
  const g = useWidgetGeneration(widgetId)
  g.generating.value = false
  g.streamedCode.value = ''
  g.error.value = null
  g.revision.value = 0
  g.phase.value = 'idle'
  g.thinking.value = ''
  g.docReads.value = []
  g.chatMessages.value = []
}
