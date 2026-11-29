// Where the handset — and the phone's video inside it — goes in a widget body of
// any shape.
//
// The box is reshaped to the handset when the phone is created, but a box is a
// box: it gets resized, tiled, joined, reflowed on a small screen. The handset is
// therefore always LETTERBOXED — the largest handset that fits the body, centred —
// rather than stretched. Its screen keeps the DEVICE's aspect (the hardware
// profile's display, 1080×2400 for the Pixel 8 profile; the session reports the
// real one), framed by a thin bezel, a status line above and the navigation chin
// below. Pure, so the arithmetic is unit-tested; the component feeds it a
// ResizeObserver's rect.
//
// The handset BODY fills the whole box (the box is the phone, no margin around it);
// only the screen inside is letterboxed, any slack going to the bezels and chin.

/** width / height of the device screen until the session reports the real one. */
export const PHONE_ASPECT = 9 / 20

/** The handset's chrome around the screen, in CSS px. */
export const HANDSET = {
  /** Left/right bezel. */
  side: 6,
  /** The status line above the screen (live dot, timer, number). */
  top: 22,
  /** The navigation chin below the screen (Back / Home / Recents, tools). */
  chin: 44
} as const

export interface LetterboxRect {
  x: number
  y: number
  w: number
  h: number
}

/** The largest `aspect`-shaped rectangle inside `box`, centred, on whole pixels
 *  (a half-pixel edge blurs the video). Never larger than the box on either axis. */
export function fitAspect(box: { w: number; h: number }, aspect: number = PHONE_ASPECT): LetterboxRect {
  const bw = Math.max(0, Math.floor(box.w))
  const bh = Math.max(0, Math.floor(box.h))
  if (!bw || !bh || !(aspect > 0)) return { x: 0, y: 0, w: 0, h: 0 }
  // Pick the limiting axis once and keep it whole; only the other axis rounds.
  const heightLimited = bw / bh >= aspect
  const w = heightLimited ? Math.min(bw, Math.floor(bh * aspect)) : bw
  const h = heightLimited ? bh : Math.min(bh, Math.floor(bw / aspect))
  return { w, h, x: Math.floor((bw - w) / 2), y: Math.floor((bh - h) / 2) }
}

export interface HandsetLayout {
  /** The whole handset (bezel included), in the box's coordinates. */
  frame: LetterboxRect
  /** The device screen, in the box's coordinates. */
  screen: LetterboxRect
}

/**
 * The largest handset that fits `box`: a screen at `aspect` plus the fixed chrome.
 * A box too small for the chrome gets the screen alone (letterboxed), so a tiny
 * tile still shows the device rather than nothing.
 */
export function fitHandset(box: { w: number; h: number }, aspect: number = PHONE_ASPECT): HandsetLayout {
  const bw = Math.max(0, Math.floor(box.w))
  const bh = Math.max(0, Math.floor(box.h))
  const chromeW = HANDSET.side * 2
  const chromeH = HANDSET.top + HANDSET.chin
  if (bw <= chromeW + 40 || bh <= chromeH + 80) {
    const screen = fitAspect({ w: bw, h: bh }, aspect)
    return { frame: screen, screen }
  }
  const inner = fitAspect({ w: bw - chromeW, h: bh - chromeH }, aspect)
  const frame = { x: 0, y: 0, w: bw, h: bh }
  return { frame, screen: { w: inner.w, h: inner.h, x: HANDSET.side + inner.x, y: HANDSET.top } }
}

/** A display's aspect, or the default when it is unknown or nonsense. */
export function displayAspect(display: { width: number; height: number } | null | undefined): number {
  const w = Number(display?.width)
  const h = Number(display?.height)
  return w > 0 && h > 0 ? Math.min(w, h) / Math.max(w, h) : PHONE_ASPECT
}
