// App-wide page zoom (Settings → General): the in-app stand-in for browser
// Ctrl+/Ctrl−/Ctrl+0 (and Ctrl+wheel). Pages cannot set the browser's own zoom
// level, so we own those gestures, prevent the browser default, and apply CSS
// `zoom` on <html> — the layout-affecting scale Chromium uses for the same job.
// Steps of 10%, default 100%. Persisted and replicated as a settings doc.

import {
  reloadPersistedJsonState,
  usePersistedJsonState
} from '~/composables/ui-chrome/usePersistedState'

export const UI_ZOOM_KEY = 'nexow-ui-zoom'
export const UI_ZOOM_DEFAULT = 1
export const UI_ZOOM_STEP = 0.1
export const UI_ZOOM_MIN = 0.5
export const UI_ZOOM_MAX = 2

/** Accept any finite positive number from storage; callers clamp to the step grid. */
export function isUiZoom(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

/** Snap to the 10% grid and clamp to [50%, 200%]. */
export function clampUiZoom(value: number): number {
  const stepped = Math.round(value / UI_ZOOM_STEP) * UI_ZOOM_STEP
  return Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, Number(stepped.toFixed(2))))
}

function applyUiZoom(zoom: number): void {
  if (typeof document === 'undefined') return
  const el = document.documentElement
  if (zoom === UI_ZOOM_DEFAULT) el.style.removeProperty('zoom')
  else el.style.zoom = String(zoom)
}

let _applyBound = false
let _lastWheelStepAt = 0

/** Vitest-only: drop the apply/gesture guard so each case can re-bind cleanly. */
export function __resetUiZoomForTests(): void {
  _applyBound = false
  _lastWheelStepAt = 0
  if (typeof document !== 'undefined') document.documentElement.style.removeProperty('zoom')
}

/**
 * The applied zoom as a reactive ref, WITHOUT binding the gesture handlers
 * (`useUiZoom` — called once from app.vue — owns those).
 *
 * Read this from anything that positions chrome in px. The zoom lives on <html>,
 * so fixed/absolute elements are laid out INSIDE it and the `left`/`top` px we
 * write get multiplied by the factor on their way to the screen — while
 * `window.innerWidth`, `PointerEvent.clientX` and `getBoundingClientRect()` all
 * stay in unzoomed viewport px. Divide those by the factor to land back in the
 * space the styles are read in, or a zoomed-in app parks the tray/dock/menu past
 * the window edge. (`localFrame()` does the same job for a measured SVG host.)
 */
export function useUiZoomFactor(): ComputedRef<number> {
  const zoom = useState<number>(UI_ZOOM_KEY, () => UI_ZOOM_DEFAULT)
  // Storage can hold an off-grid value until the apply watcher normalizes it;
  // never hand a divisor of 0/NaN to the geometry.
  return computed(() => (isUiZoom(zoom.value) ? zoom.value : UI_ZOOM_DEFAULT))
}

/** True for the browser's page-zoom chords (Ctrl/Cmd + ±/0), including numpad. */
export function isBrowserZoomChord(e: KeyboardEvent): 'in' | 'out' | 'reset' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null
  const key = e.key
  const code = e.code
  if (key === '=' || key === '+' || code === 'NumpadAdd') return 'in'
  if (key === '-' || key === '_' || code === 'NumpadSubtract') return 'out'
  if (key === '0' || code === 'Numpad0' || code === 'Digit0') return 'reset'
  return null
}

export function useUiZoom() {
  const zoom = usePersistedJsonState(UI_ZOOM_KEY, () => UI_ZOOM_DEFAULT, isUiZoom)

  function zoomBy(delta: number) {
    zoom.value = clampUiZoom(zoom.value + delta)
  }

  function zoomIn() {
    zoomBy(UI_ZOOM_STEP)
  }

  function zoomOut() {
    zoomBy(-UI_ZOOM_STEP)
  }

  function resetZoom() {
    zoom.value = UI_ZOOM_DEFAULT
  }

  if (import.meta.client && !_applyBound) {
    _applyBound = true
    // Detached scope: first caller may be a remounting settings panel; without
    // this the apply watcher dies with that component and zoom stops updating.
    effectScope(true).run(() => {
      watch(zoom, (v) => {
        const next = clampUiZoom(v)
        applyUiZoom(next)
        // Normalize off-grid / out-of-range values read from storage.
        if (next !== v) zoom.value = next
      }, { immediate: true })

      // Own the browser's zoom gestures so Settings buttons and Ctrl± share one
      // scale (otherwise native browser zoom stacks on top of CSS zoom).
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.isComposing || e.keyCode === 229) return
        // Capture-phase: yield to shortcut recording so Ctrl± can be bound.
        if (useShortcutConfig().recording.value) return
        const chord = isBrowserZoomChord(e)
        if (!chord) return
        e.preventDefault()
        if (chord === 'in') zoomIn()
        else if (chord === 'out') zoomOut()
        else resetZoom()
      }

      const onWheel = (e: WheelEvent) => {
        if (!(e.ctrlKey || e.metaKey)) return
        // Required to stop the browser's own pinch/Ctrl-wheel page zoom.
        e.preventDefault()
        if (e.deltaY === 0) return
        // Trackpads emit a stream of tiny deltas; throttle to one step.
        const now = Date.now()
        if (now - _lastWheelStepAt < 80) return
        _lastWheelStepAt = now
        if (e.deltaY < 0) zoomIn()
        else zoomOut()
      }

      window.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    })
  }

  const label = computed(() => `${Math.round(zoom.value * 100)}%`)
  const canZoomOut = computed(() => zoom.value > UI_ZOOM_MIN + 1e-9)
  const canZoomIn = computed(() => zoom.value < UI_ZOOM_MAX - 1e-9)

  return {
    zoom,
    label,
    canZoomIn,
    canZoomOut,
    zoomIn,
    zoomOut,
    resetZoom
  }
}

/** Re-read from storage (account switch / inbound settings sync) and re-apply. */
export function reloadUiZoom(): void {
  reloadPersistedJsonState(UI_ZOOM_KEY, () => UI_ZOOM_DEFAULT, isUiZoom)
  if (!import.meta.client) return
  const state = useState<number>(UI_ZOOM_KEY, () => UI_ZOOM_DEFAULT)
  applyUiZoom(clampUiZoom(state.value))
}
