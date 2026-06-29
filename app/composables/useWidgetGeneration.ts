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

export interface WidgetGeneration {
  /** True while a generation request is streaming. */
  generating: Ref<boolean>
  /** The generated code as it streams in (for a live preview). */
  streamedCode: Ref<string>
  /** The last generation error message, or null. */
  error: Ref<string | null>
  /** Bumped once a new active version is persisted; a completion signal. */
  revision: Ref<number>
}

export function useWidgetGeneration(widgetId: string): WidgetGeneration {
  return {
    generating: useState<boolean>(`nexow-widget-generating-${widgetId}`, () => false),
    streamedCode: useState<string>(`nexow-widget-streamed-${widgetId}`, () => ''),
    error: useState<string | null>(`nexow-widget-generror-${widgetId}`, () => null),
    revision: useState<number>(`nexow-widget-revision-${widgetId}`, () => 0)
  }
}

/**
 * Reset a removed widget's generation state so the global useState registry —
 * notably the (potentially large) streamedCode string — doesn't retain entries for
 * widgets that no longer exist across a long authoring session
 * (SCALABILITY_FINDINGS #49). Call on actual removal, not on a view toggle.
 */
export function clearWidgetGeneration(widgetId: string): void {
  const g = useWidgetGeneration(widgetId)
  g.generating.value = false
  g.streamedCode.value = ''
  g.error.value = null
  g.revision.value = 0
}
