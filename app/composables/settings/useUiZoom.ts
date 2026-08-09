// App-wide UI zoom (Settings → General): scales the whole document like browser
// zoom, in 25% steps, default 100%. Persisted in localStorage and replicated as a
// settings doc so it follows the account — same contract as panel behaviour and
// address-bar sync.

import {
  reloadPersistedJsonState,
  usePersistedJsonState
} from '~/composables/ui-chrome/usePersistedState'

export const UI_ZOOM_KEY = 'nexow-ui-zoom'
export const UI_ZOOM_DEFAULT = 1
export const UI_ZOOM_STEP = 0.25
export const UI_ZOOM_MIN = 0.5
export const UI_ZOOM_MAX = 2

/** Accept any finite positive number from storage; callers clamp to the step grid. */
export function isUiZoom(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

/** Snap to the 25% grid and clamp to [50%, 200%]. */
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

/** Vitest-only: drop the apply watcher guard so each case can re-bind cleanly. */
export function __resetUiZoomForTests(): void {
  _applyBound = false
  if (typeof document !== 'undefined') document.documentElement.style.removeProperty('zoom')
}

export function useUiZoom() {
  const zoom = usePersistedJsonState(UI_ZOOM_KEY, () => UI_ZOOM_DEFAULT, isUiZoom)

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
    })
  }

  const label = computed(() => `${Math.round(zoom.value * 100)}%`)
  const canZoomOut = computed(() => zoom.value > UI_ZOOM_MIN + 1e-9)
  const canZoomIn = computed(() => zoom.value < UI_ZOOM_MAX - 1e-9)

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
