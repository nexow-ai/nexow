// Layout choreography — the canvas's "something is composing this screen" state.
//
// A widget the Copilot builds does not simply appear: the box is added, its code
// streams in, and then the whole screen re-tiles around it. Without a signal, all
// of that reads as a jump — boxes teleport to new rects and a finished widget pops
// into existence with no relationship to the sentence that asked for it.
//
// So the store publishes marks and the boxes paint them:
//   - ARRIVING: this box was just created (it materializes onto the canvas),
//   - ARRANGING: this box is gliding to a newly composed position/size,
//   - LANDING:  this box exists but is not painted yet — a flyer is travelling
//               toward it and will hand off when it arrives (useSiteLaunch),
//   - SETTLING: that handoff, a plain opacity fade with no transform.
//
// Arriving/arranging are transient: they auto-expire after the CSS they drive has
// run, so a mark can never get stuck on a box and nothing needs an "end" call at
// the call site (the arranging path runs from a store action that has no lifecycle
// of its own). LANDING is the exception — it HIDES content, so the happy path must
// end it explicitly via clearLanding and the timer is only a failsafe.
//
// Deliberately a leaf module with no store import — useDashboards marks, WidgetBox
// reads, and neither has to know about the other.

import type { Ref } from 'vue'

/** How long a box keeps the "arriving" mark (matches the materialize keyframes). */
export const ARRIVE_MS = 720
/** How long a box keeps the "arranging" mark (matches the box glide transition). */
export const ARRANGE_MS = 620
/** Ceiling on how long a box may stay hidden waiting for its flyer. Purely a
 *  failsafe: a cancelled or crashed flight must never leave an invisible widget. */
export const LAND_MS = 1600
/** How long the post-flight fade runs (matches the settle keyframes). */
export const SETTLE_MS = 160

/** Module-level timers, keyed by box id, so a re-mark restarts rather than stacks. */
const arriveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const arrangeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const landTimers = new Map<string, ReturnType<typeof setTimeout>>()
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>()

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

/**
 * Hide a box that a flyer is travelling toward. The box stays in the layout — it
 * is opacity 0, not display:none — so its rect is measurable (the flyer needs the
 * real destination) and so its neighbours re-tile during the flight.
 *
 * Unlike the other marks this one must be ended explicitly by whoever set it, on
 * BOTH the success and the failure path; LAND_MS only stops a crashed flight from
 * leaving a permanently invisible widget.
 */
export function markLanding(boxId: string): void {
  if (!import.meta.client || !boxId) return
  add(ids('nexow-layout-landing'), landTimers, boxId, LAND_MS)
}

/** End a landing early — the flyer arrived (or gave up). */
export function clearLanding(boxId: string): void {
  if (!import.meta.client || !boxId) return
  const t = landTimers.get(boxId)
  if (t) {
    clearTimeout(t)
    landTimers.delete(boxId)
  }
  const list = ids('nexow-layout-landing')
  if (list.value.includes(boxId)) list.value = list.value.filter((x) => x !== boxId)
}

/**
 * Reveal a box a flyer just landed on. Opacity only, deliberately NOT
 * markArriving: the arrive keyframes start at scale(.94)+blur, so a card that has
 * just settled at exactly this rect would visibly pop back and re-grow — a double
 * bounce that breaks the illusion of one continuous object.
 */
export function markSettling(boxId: string): void {
  if (!import.meta.client || !boxId) return
  add(ids('nexow-layout-settling'), settleTimers, boxId, SETTLE_MS)
}

/** Clear every mark (screen switch, account switch, tests). */
export function clearChoreography(): void {
  if (!import.meta.client) return
  for (const t of arriveTimers.values()) clearTimeout(t)
  for (const t of arrangeTimers.values()) clearTimeout(t)
  for (const t of landTimers.values()) clearTimeout(t)
  for (const t of settleTimers.values()) clearTimeout(t)
  arriveTimers.clear()
  arrangeTimers.clear()
  landTimers.clear()
  settleTimers.clear()
  ids('nexow-layout-arriving').value = []
  ids('nexow-layout-arranging').value = []
  ids('nexow-layout-landing').value = []
  ids('nexow-layout-settling').value = []
}

export function useLayoutChoreography() {
  const arriving = ids('nexow-layout-arriving')
  const arranging = ids('nexow-layout-arranging')
  const landing = ids('nexow-layout-landing')
  const settling = ids('nexow-layout-settling')
  return {
    arriving,
    arranging,
    landing,
    settling,
    isArriving: (id: string) => arriving.value.includes(id),
    isArranging: (id: string) => arranging.value.includes(id),
    isLanding: (id: string) => landing.value.includes(id),
    isSettling: (id: string) => settling.value.includes(id),
    markArriving,
    markArranging,
    markLanding,
    clearLanding,
    markSettling,
    clearChoreography
  }
}
