// The "ghost fly": after a widget's FIRST version renders, a thumbnail of it arcs
// from its box on the canvas into the Library toggle in the header, so the user sees
// where their creation was filed. Mirrors the Copilot transfer flyer
// (useCopilotTransfer) but targets the Library panel button instead of the Copilot
// prompt. Skipped when reduced-motion is on, the library is already open, or either
// the source box / target button can't be measured.

export interface WidgetFlyRequest {
  id: string
  /** Thumbnail data URL of the rendered widget. */
  dataUrl: string
  from: { x: number; y: number }
  to: { x: number; y: number }
}

// The header Library toggle carries data-panel-toggle="library" (inline) or, when
// the header collapses the panel strip into one trigger, data-panel-toggle="panels".
const LIBRARY_TARGET_SELECTORS = ['[data-panel-toggle="library"]', '[data-panel-toggle="panels"]']

function center(rect: DOMRect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function prefersReducedMotion(): boolean {
  return import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function firstMeasurable(selectors: string[]): DOMRect | null {
  for (const sel of selectors) {
    const el = document.querySelector(sel)
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) return rect
    }
  }
  return null
}

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

// Module-scoped so every WidgetView instance shares one "already flew" set — a
// widget's ghost flies at most once per session (on its first rendered version).
const _flown = new Set<string>()

export function useWidgetFly() {
  const request = useState<WidgetFlyRequest | null>('nexow-widget-fly', () => null)
  // Pulses the Library toggle when the ghost lands (Phase 4 wires the button to it).
  const landing = useState<boolean>('nexow-widget-fly-landing', () => false)

  function clearRequest() {
    request.value = null
  }

  function pulseTarget() {
    landing.value = true
    if (import.meta.client) window.setTimeout(() => { landing.value = false }, 520)
  }

  /**
   * Fly `dataUrl` from the widget's canvas box into the Library toggle. Returns true
   * if the animation was scheduled, false when it was skipped (reduced motion, no
   * image, or an unmeasurable source/target — the caller treats every case as "done"
   * so the once-per-widget guard still trips).
   */
  function flyToLibrary(opts: { widgetId: string; dataUrl: string }): boolean {
    if (!import.meta.client || prefersReducedMotion() || !opts.dataUrl) return false
    const sourceEl = document.querySelector(`[data-widget-id="${opts.widgetId}"]`)
    if (!sourceEl) return false
    const sRect = sourceEl.getBoundingClientRect()
    if (!(sRect.width > 0 && sRect.height > 0)) return false
    const tRect = firstMeasurable(LIBRARY_TARGET_SELECTORS)
    if (!tRect) return false
    request.value = { id: uid(), dataUrl: opts.dataUrl, from: center(sRect), to: center(tRect) }
    return true
  }

  /** True once this widget's ghost has flown (or been resolved as not-first) this
   *  session, so later versions don't re-fly. */
  function hasFlown(widgetId: string): boolean {
    return _flown.has(widgetId)
  }

  function markFlown(widgetId: string): void {
    _flown.add(widgetId)
  }

  return { request, landing, clearRequest, pulseTarget, flyToLibrary, hasFlown, markFlown }
}
