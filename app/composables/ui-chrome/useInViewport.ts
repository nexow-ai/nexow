// "Is this element actually on screen right now?" — answered by ONE shared
// IntersectionObserver for the whole app.
//
// Several surfaces need this (decorative animation, deferred work, lazy media) and
// each one creating its own observer defeats the point: observers are not free, and a
// screenful of widgets would create a screenful of them. One observer with a callback
// map costs the same as one.
//
// It also folds in `document.hidden`, because "on screen" in a backgrounded tab is
// false for every purpose a caller has: a paused animation in a hidden tab is the
// whole reason to ask.
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

let _observer: IntersectionObserver | null = null
const _targets = new WeakMap<Element, (visible: boolean) => void>()

/** Refs that want to know when the tab's visibility flips. */
const _docListeners = new Set<() => void>()
let _docWired = false
const _docVisible = ref(true)

function wireDocument(): void {
  if (_docWired || typeof document === 'undefined') return
  _docWired = true
  _docVisible.value = !document.hidden
  document.addEventListener('visibilitychange', () => {
    _docVisible.value = !document.hidden
    for (const cb of _docListeners) cb()
  })
}

function observer(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null
  if (!_observer) {
    _observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) _targets.get(e.target)?.(e.isIntersecting)
      },
      // A sliver counts: a widget peeking in at the edge of a scrolled canvas is
      // visible to the user, and the margin starts work just before it arrives.
      { rootMargin: '96px', threshold: 0 }
    )
  }
  return _observer
}

/**
 * Track whether `el` is in the viewport AND the tab is foregrounded.
 *
 * Defaults to `true` when IntersectionObserver is unavailable (older Safari, SSR,
 * unit tests): a caller that gates work on this must degrade to doing the work, never
 * to doing nothing.
 */
export function useInViewport(el: Ref<HTMLElement | null | undefined>): Ref<boolean> {
  const inView = ref(true)
  const visible = ref(true)

  const sync = () => { visible.value = inView.value && _docVisible.value }

  onMounted(() => {
    wireDocument()
    _docListeners.add(sync)
    const node = el.value
    const io = observer()
    if (!node || !io) { sync(); return }
    _targets.set(node, (v) => { inView.value = v; sync() })
    io.observe(node)
    sync()
  })

  onBeforeUnmount(() => {
    _docListeners.delete(sync)
    const node = el.value
    if (node) {
      _targets.delete(node)
      _observer?.unobserve(node)
    }
  })

  return visible
}

/** Test hook: drop the shared observer between cases. */
export function __resetInViewport(): void {
  _observer?.disconnect()
  _observer = null
  _docListeners.clear()
  _docVisible.value = true
}
