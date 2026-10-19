// "What is it doing right now" — the one-line status behind a running widget build,
// derived from the shared per-widget generation state.
//
// Extracted so the two places that show it agree by construction: the pending chat
// bubble's activity feed (WidgetsGenerationActivity) and the live code stage the
// composer expands into (WidgetsCodeStream). They used to be one component; the
// label logic is the part that must not drift between them.
import { computed } from 'vue'
import type { ComputedRef } from 'vue'
import type { ActivityPhase } from '~/codegen/activity'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { venueFromDocPath } from '~/codegen/activity'

/** Phases the server pushes into a job row during a detached run (see pushPhase /
 *  ActivityLoopPhase server-side) — the subset of ActivityPhase a remote mirror can
 *  actually name. Anything else (a stale/unrecognized value) falls back to local. */
const REMOTE_PHASES = new Set<string>(['thinking', 'reading-docs', 'writing', 'repairing'])

export function useGenerationStatus(widgetId: string): {
  statusLabel: ComputedRef<string>
  /** Still working (not settled into done/error). */
  busy: ComputedRef<boolean>
  /** Venue whose reference doc is being read right now (or was read last). */
  latestVenue: ComputedRef<string>
  /** A web search is in flight. */
  searching: ComputedRef<boolean>
  /** The phase actually driving the label — the local one while THIS tab is streaming,
   *  otherwise the phase mirrored from a background/cross-device build (if any). Lets a
   *  reconnect or another device show the real "reading/writing/thinking" state instead
   *  of freezing on the local default ('idle' → "Thinking…"). */
  phase: ComputedRef<ActivityPhase>
} {
  const { t } = useI18n({ useScope: 'global' })
  const { phase: localPhase, docReads, searches, generating, streamPath } = useWidgetGeneration(widgetId)
  const builds = useWidgetBuildState()

  const phase = computed<ActivityPhase>(() => {
    if (generating.value) return localPhase.value
    const remote = builds.value[widgetId]?.phase
    return remote && REMOTE_PHASES.has(remote) ? (remote as ActivityPhase) : localPhase.value
  })

  const latestVenue = computed(() => {
    // Doc-read detail is local-only — the server only pushes the coarse phase, not the
    // path being read — so a cross-device "reading" phase names no venue and falls back
    // to the generic label below. Acceptable: today it shows nothing phase-specific at all.
    const active = [...docReads.value].reverse().find((d) => !d.done) ?? docReads.value.at(-1)
    return active ? venueFromDocPath(active.path) : ''
  })

  // A web search is running (or was the last activity) but no venue doc read is active.
  const searching = computed(() => searches.value.some((s) => !s.done))

  const statusLabel = computed(() => {
    switch (phase.value) {
      case 'reading-docs':
        if (searching.value) return t('widget.activity.searching')
        return latestVenue.value
          ? t('widget.activity.reading', { venue: latestVenue.value.toUpperCase() })
          : t('widget.activity.readingGeneric')
      case 'writing':
        return streamPath.value
          ? t('widget.activity.writingFile', { file: streamPath.value })
          : t('widget.activity.writing')
      case 'repairing':
        return t('widget.activity.repairing')
      case 'done':
        return t('widget.activity.done')
      case 'error':
        return t('widget.activity.error')
      case 'thinking':
      default:
        return t('widget.activity.thinking')
    }
  })

  const busy = computed(() => phase.value !== 'done' && phase.value !== 'error')

  return { statusLabel, busy, latestVenue, searching, phase }
}
