import { computed, onScopeDispose, reactive, ref, watch, type ComputedRef, type Ref } from 'vue'

// A global cap on how many widget runtimes may be LIVE (mounting a sandboxed
// iframe with a JS VM + data subscriptions) at once — the concurrency-cap half of
// SCALABILITY_BACKLOG #13. Per-workspace and per-screen gating already keep only
// the visible screen's widgets "wanting" to be live; this is the final safety net
// so a single pathologically dense screen (dozens of widgets) still can't mount an
// unbounded number of iframes.
//
// Only widgets whose screen is active register as "wanting" to be live. When more
// want to be live than the cap allows, the most-recently-activated ones win and
// the overflow renders the same lightweight placeholder an off-screen widget does
// (WidgetView), so nothing errors — the heaviest screens just degrade gracefully.
// In normal use (a handful of widgets per screen) the cap never binds and every
// visible widget is live.
const MAX_LIVE = 40

let seq = 0
// id -> activation recency (higher = more recently made active). Holds only the
// widgets currently wanting to be live; an inactive/unmounted widget is removed.
const wants = reactive(new Map<string, number>())

// The granted-live set: everything under the cap, otherwise the most-recent MAX_LIVE.
const grantedSet = computed<Set<string>>(() => {
  if (wants.size <= MAX_LIVE) return new Set(wants.keys())
  const top = [...wants.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_LIVE)
  return new Set(top.map(([id]) => id))
})

/**
 * Register a widget's desire to be live (its screen is active) and get back a
 * reactive flag for whether it's actually granted a live-runtime slot. Handles a
 * changing widget id and cleans up on unmount.
 */
export function useWidgetRuntimeBudget(idGetter: () => string, active: Ref<boolean>): ComputedRef<boolean> {
  const currentId = ref(idGetter())

  watch(
    [active, idGetter] as const,
    ([a, id]) => {
      if (id !== currentId.value) {
        wants.delete(currentId.value)
        currentId.value = id
      }
      if (a) wants.set(id, ++seq)
      else wants.delete(id)
    },
    { immediate: true }
  )

  onScopeDispose(() => wants.delete(currentId.value))

  return computed(() => grantedSet.value.has(currentId.value))
}

/** Test-only: reset the shared budget state between suites. */
export function resetWidgetRuntimeBudget(): void {
  wants.clear()
  seq = 0
}

/** Test/introspection-only: how many widget runtimes are currently granted live. */
export function widgetRuntimeLiveCount(): number {
  return grantedSet.value.size
}
