// Layout choreography — the canvas's "something is composing this screen" state.
//
// A widget the Copilot builds does not simply appear: the box is added, its code
// streams in, and then the whole screen re-tiles around it. Without a signal, all
// of that reads as a jump — boxes teleport to new rects and a finished widget pops
// into existence with no relationship to the sentence that asked for it.
//
// So the store publishes two marks and the boxes paint them:
//   - ARRIVING: this box was just created (it materializes onto the canvas),
//   - ARRANGING: this box is gliding to a newly composed position/size.
//
// Both are transient: they auto-expire after the CSS they drive has run, so a mark
// can never get stuck on a box and nothing needs an "end" call at the call site
// (the arranging path runs from a store action that has no lifecycle of its own).
//
// Deliberately a leaf module with no store import — useDashboards marks, WidgetBox
// reads, and neither has to know about the other.

import type { Ref } from 'vue'

/** How long a box keeps the "arriving" mark (matches the materialize keyframes). */
export const ARRIVE_MS = 720
/** How long a box keeps the "arranging" mark (matches the box glide transition). */
export const ARRANGE_MS = 620

/** Module-level timers, keyed by box id, so a re-mark restarts rather than stacks. */
const arriveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const arrangeTimers = new Map<string, ReturnType<typeof setTimeout>>()

function ids(key: string): Ref<string[]> {
  return useState<string[]>(key, () => [])
}

function add(list: Ref<string[]>, timers: Map<string, ReturnType<typeof setTimeout>>, id: string, ms: number): void {
  const prev = timers.get(id)
  if (prev) clearTimeout(prev)
  if (!list.value.includes(id)) list.value = [...list.value, id]
  timers.set(id, setTimeout(() => {
    timers.delete(id)
    list.value = list.value.filter((x) => x !== id)
  }, ms))
}

/**
 * Mark boxes as gliding to a composed position. Called from the store's layout
 * actions, which may run outside a component — safe, because useState works
 * anywhere in the Nuxt app context and the timers are plain module state.
 */
export function markArranging(boxIds: string[]): void {
  if (!import.meta.client || !boxIds.length) return
  const list = ids('nexow-layout-arranging')
  for (const id of boxIds) add(list, arrangeTimers, id, ARRANGE_MS)
}

/** Mark a box as just born — it materializes onto the canvas. */
export function markArriving(boxId: string): void {
  if (!import.meta.client || !boxId) return
  add(ids('nexow-layout-arriving'), arriveTimers, boxId, ARRIVE_MS)
}

/** Clear every mark (screen switch, account switch, tests). */
export function clearChoreography(): void {
  if (!import.meta.client) return
  for (const t of arriveTimers.values()) clearTimeout(t)
  for (const t of arrangeTimers.values()) clearTimeout(t)
  arriveTimers.clear()
  arrangeTimers.clear()
  ids('nexow-layout-arriving').value = []
  ids('nexow-layout-arranging').value = []
}

export function useLayoutChoreography() {
  const arriving = ids('nexow-layout-arriving')
  const arranging = ids('nexow-layout-arranging')
  return {
    arriving,
    arranging,
    isArriving: (id: string) => arriving.value.includes(id),
    isArranging: (id: string) => arranging.value.includes(id),
    markArriving,
    markArranging,
    clearChoreography
  }
}
