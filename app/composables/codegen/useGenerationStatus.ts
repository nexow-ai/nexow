// "What is it doing right now" — the one-line status behind a running widget build,
// derived from the shared per-widget generation state.
//
// Extracted so the two places that show it agree by construction: the pending chat
// bubble's activity feed (WidgetsGenerationActivity) and the live code stage the
// composer expands into (WidgetsCodeStream). They used to be one component; the
// label logic is the part that must not drift between them.
import { computed } from 'vue'
import type { ComputedRef } from 'vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { venueFromDocPath } from '~/codegen/activity'

export function useGenerationStatus(widgetId: string): {
  statusLabel: ComputedRef<string>
  /** Still working (not settled into done/error). */
  busy: ComputedRef<boolean>
  /** Venue whose reference doc is being read right now (or was read last). */
  latestVenue: ComputedRef<string>
  /** A web search is in flight. */
  searching: ComputedRef<boolean>
} {
  const { t } = useI18n({ useScope: 'global' })
  const { phase, docReads, searches } = useWidgetGeneration(widgetId)

  const latestVenue = computed(() => {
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
        return t('widget.activity.writing')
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

  return { statusLabel, busy, latestVenue, searching }
}
