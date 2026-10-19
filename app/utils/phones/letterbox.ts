// Where the phone's video goes inside a widget body of any shape.
//
// The box is reshaped to the handset aspect when the phone is created, but a box
// is a box: it gets resized, tiled, joined, reflowed on a small screen. The player
// is therefore always LETTERBOXED — the largest handset-shaped rectangle that
// fits the body, centred — rather than stretched. Pure, so the arithmetic is
// unit-tested; the component feeds it a ResizeObserver's rect.

import { presetAspect } from '~/utils/dashboard/layout'

/** width / height of a handset screen, from the layout engine's `phone` preset. */
export const PHONE_ASPECT = presetAspect('phone') ?? 9 / 19.5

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
  // Re-clamping both ways shaved a pixel off the limiting axis for nothing.
  const heightLimited = bw / bh >= aspect
  const w = heightLimited ? Math.min(bw, Math.floor(bh * aspect)) : bw
  const h = heightLimited ? bh : Math.min(bh, Math.floor(bw / aspect))
  return { w, h, x: Math.floor((bw - w) / 2), y: Math.floor((bh - h) / 2) }
}
