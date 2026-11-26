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
  if (zoom === UI_ZOOM_DEFAULT) {
    el.style.removeProperty('zoom')
    el.style.removeProperty('--nexow-ui-zoom')
  } else {
    el.style.zoom = String(zoom)
    // Read by the popper-wrapper rule in main.css (Floating UI is zoom-blind).
    el.style.setProperty('--nexow-ui-zoom', String(zoom))
  }
}

let _applyBound = false
let _lastWheelStepAt = 0
/** Direction of the wheel events that arrived inside the current throttle window. */
let _pendingWheel: 'in' | 'out' | null = null
let _wheelTimer: ReturnType<typeof setTimeout> | null = null
/**
 * One zoom step is one full relayout of the document — CSS `zoom` on <html> re-lays
 * out every panel, every screen and every widget iframe, which on a loaded workspace
 * is 100-200ms of main thread. A wheel flick delivers a dozen events in half a second,
 * and stepping on each of them queued a second or more of back-to-back relayouts
 * (measured: twelve long tasks, a 300ms p95 frame). So the first event steps at once,
 * and the rest of the burst collapses to at most one step per window, in the direction
 * of the latest event. A held wheel still zooms steadily — four steps a second — and a
 * flick lands two or three instead of twelve.
 */
const WHEEL_STEP_WINDOW_MS = 250

/** Vitest-only: drop the apply/gesture guard so each case can re-bind cleanly. */
export function __resetUiZoomForTests(): void {
  _applyBound = false
  _lastWheelStepAt = 0
  _pendingWheel = null
  if (_wheelTimer) { clearTimeout(_wheelTimer); _wheelTimer = null }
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

      const stepWheel = (dir: 'in' | 'out') => {
        _lastWheelStepAt = Date.now()
        if (dir === 'in') zoomIn()
        else zoomOut()
      }
      const flushWheel = () => {
        _wheelTimer = null
        const dir = _pendingWheel
        _pendingWheel = null
        if (!dir) return
        stepWheel(dir)
        // Keep the cadence while events keep coming: the next burst waits a window too.
        _wheelTimer = setTimeout(flushWheel, WHEEL_STEP_WINDOW_MS)
      }
      const onWheel = (e: WheelEvent) => {
        if (!(e.ctrlKey || e.metaKey)) return
        // Surfaces that use Ctrl+wheel / pinch for their own zoom (a 3D scene) opt out.
        if (e.target instanceof Element && e.target.closest('[data-no-ui-zoom]')) return
        // Required to stop the browser's own pinch/Ctrl-wheel page zoom.
        e.preventDefault()
        if (e.deltaY === 0) return
        const dir: 'in' | 'out' = e.deltaY < 0 ? 'in' : 'out'
        const since = Date.now() - _lastWheelStepAt
        if (_wheelTimer || since < WHEEL_STEP_WINDOW_MS) {
          _pendingWheel = dir
          if (!_wheelTimer) _wheelTimer = setTimeout(flushWheel, Math.max(0, WHEEL_STEP_WINDOW_MS - since))
          return
        }
        stepWheel(dir)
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
