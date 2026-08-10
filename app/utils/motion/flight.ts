// Shared plumbing for the app's flyers — the teleported elements that travel
// between two places to show where something went (GhostFly, TransferFly,
// SiteLaunchFly).
//
// These four helpers existed verbatim in both useWidgetFly and useCopilotTransfer
// before a third flyer made the duplication indefensible. DOM-aware but
// framework-free, so it stays testable without mounting anything.

/** A rectangle in viewport (client) coordinates. */
export interface FlyRect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * How the text a flyer starts as was actually painted, lifted off the element the
 * user clicked. A flyer that says "this thing you clicked is moving" is only
 * convincing if the first frame is indistinguishable from what was already on
 * screen — a chip in OUR type styles reads as a new control appearing, not as the
 * link leaving. Optional everywhere: a link inside a widget's sandbox is in
 * another document we can't measure, and the flyer falls back to its own styling.
 */
export interface FlyTextStyle {
  /** The `font` shorthand, resolved. */
  font: string
  color: string
  letterSpacing?: string
  /** 'underline', 'none', … — chat links are underlined and it shows. */
  textDecorationLine?: string
  /** The copilot's CRT skin gives its text a phosphor glow; without this the
   *  twin is subtly flatter than the line it left. */
  textShadow?: string
}

/** Read the paint of a real element, for a flyer that has to start as its twin. */
export function flyTextStyleOf(el: Element): FlyTextStyle | null {
  if (!import.meta.client || typeof getComputedStyle !== 'function') return null
  const s = getComputedStyle(el)
  const font = s.font || `${s.fontStyle} ${s.fontWeight} ${s.fontSize}/${s.lineHeight} ${s.fontFamily}`
  if (!font.trim()) return null
  return {
    font,
    color: s.color,
    letterSpacing: s.letterSpacing,
    textDecorationLine: s.textDecorationLine,
    ...(s.textShadow && s.textShadow !== 'none' ? { textShadow: s.textShadow } : {})
  }
}

/**
 * The house easing. Appears ~50 times as a literal across app/; new motion should
 * import it, but the existing literals are deliberately left alone — a blind
 * 50-site replace would touch CSS whose curve happens to coincide rather than
 * meaning "the standard one".
 */
export const EASE_STANDARD = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function center(rect: DOMRect | FlyRect): { x: number; y: number } {
  // Both shapes carry x/y; only the size fields differ in name.
  const w = 'width' in rect ? rect.width : rect.w
  const h = 'height' in rect ? rect.height : rect.h
  return { x: rect.x + w / 2, y: rect.y + h / 2 }
}

export function toFlyRect(rect: DOMRect): FlyRect {
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
}

export function prefersReducedMotion(): boolean {
  return import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function firstMeasurable(selectors: string[]): DOMRect | null {
  for (const sel of selectors) {
    const el = document.querySelector(sel)
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) return rect
    }
  }
  return null
}

export function motionUid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

/** True when the rect is at least partly inside the viewport. */
export function rectInViewport(r: FlyRect, pad = 0): boolean {
  if (!import.meta.client) return false
  return r.y + r.h > pad && r.y < window.innerHeight - pad
    && r.x + r.w > pad && r.x < window.innerWidth - pad
}

/**
 * Wait until `el`'s rect stops moving, then return it.
 *
 * A flyer's destination is routinely still settling when it is measured — the box
 * was created one tick ago, the canvas is mid-smooth-scroll, or a phone reflow is
 * re-stacking. Generalises useCopilotTransfer's waitForPromptTarget, which polls
 * for a target that does not exist yet; this also polls for one that exists but
 * has not stopped. Returns null if the element never becomes measurable.
 */
export function waitForStableRect(el: Element, maxMs = 600): Promise<DOMRect | null> {
  return new Promise((resolve) => {
    if (!import.meta.client) {
      resolve(null)
      return
    }
    const started = performance.now()
    let last: DOMRect | null = null
    let stableFrames = 0

    const tick = () => {
      const rect = el.getBoundingClientRect()
      const measurable = rect.width > 0 && rect.height > 0
      if (measurable && last
        && Math.abs(rect.left - last.left) < 0.5 && Math.abs(rect.top - last.top) < 0.5
        && Math.abs(rect.width - last.width) < 0.5 && Math.abs(rect.height - last.height) < 0.5) {
        // Two identical frames is enough; one can coincide with a paused scroll.
        if (++stableFrames >= 2) {
          resolve(rect)
          return
        }
      } else {
        stableFrames = 0
      }
      last = rect
      if (performance.now() - started >= maxMs) {
        resolve(measurable ? rect : null)
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
