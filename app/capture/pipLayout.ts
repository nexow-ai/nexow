// Geometry for the recorded frame: how the captured surface is fitted into the
// fixed output canvas, and where the camera circle sits inside the region being
// recorded.
//
// All of it is arithmetic, deliberately kept out of the draw loop's file so it
// can be tested without a canvas.
//
// `containRect` exists because of a failure mode rather than taste: the output
// canvas is fixed for the whole recording, because resizing a canvas mid-stream
// makes encoders drop or stretch frames. When the shared surface changes shape
// (the window is resized), the frame is letterboxed into the fixed canvas
// instead of the canvas following it.
//
// THE BUBBLE IS NOT DRAWN BY THE COMPOSITOR
// It is a DOM element inside the cropped region (components/capture/CameraBubble.vue),
// because Region Capture includes whatever is painted over its target. So the
// functions below are used by that component to lay itself out in CSS pixels —
// not by the encode. Its position is stored NORMALIZED (a 0..1 fraction of the
// frame) so it survives the frame being resized mid-recording, and every reader
// clamps, so a stored position can never render half outside the recording.

export type BubbleSize = 'sm' | 'md' | 'lg'

export const BUBBLE_SIZES: BubbleSize[] = ['sm', 'md', 'lg']

/** Diameter as a fraction of the frame's SHORT edge, so a wide frame doesn't
 *  get a bubble that swallows a third of the picture. */
const BUBBLE_SCALE: Record<BubbleSize, number> = { sm: 0.14, md: 0.2, lg: 0.28 }

/** Inset from the frame edges, also relative to the short edge. */
const BUBBLE_MARGIN = 0.028

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Fit `src` inside `dst` preserving aspect ratio, centred — the letterbox that
 * absorbs a mid-recording resize without touching the canvas size.
 */
export function containRect(srcW: number, srcH: number, dstW: number, dstH: number): Rect {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  const scale = Math.min(dstW / srcW, dstH / srcH)
  const width = srcW * scale
  const height = srcH * scale
  return { x: (dstW - width) / 2, y: (dstH - height) / 2, width, height }
}

export interface BubblePlacement {
  /** Destination square, in frame pixels. */
  rect: Rect
  /** Centre + radius, for anything that needs the circle rather than its box. */
  cx: number
  cy: number
  radius: number
}

/** A bubble centre as a fraction of the frame — the form that survives a resize. */
export interface BubbleCentre {
  x: number
  y: number
}

/** The circle's diameter in a `frameW × frameH` frame, in frame pixels. */
export function bubbleDiameterFor(frameW: number, frameH: number, size: BubbleSize): number {
  const short = Math.max(1, Math.min(frameW, frameH))
  // Never let the bubble exceed a third of the frame, however small the frame is.
  return Math.min(short * BUBBLE_SCALE[size], short / 3)
}

/** The inset a bubble keeps from the frame edges, in frame pixels. */
function bubbleMarginFor(frameW: number, frameH: number): number {
  return Math.max(1, Math.min(frameW, frameH)) * BUBBLE_MARGIN
}

/**
 * Pull a normalized centre back inside the frame, leaving the standard margin.
 *
 * A frame can be too small to hold the circle AND both margins — a widget
 * dragged narrower than its own bubble — which would make the low and high
 * bounds cross over. That case resolves to "centred on that axis" rather than to
 * a NaN or a circle pinned outside the frame.
 */
export function clampBubbleCentre(
  centre: BubbleCentre,
  frameW: number,
  frameH: number,
  diameter: number
): BubbleCentre {
  if (frameW <= 0 || frameH <= 0) return { x: 0.5, y: 0.5 }
  const inset = diameter / 2 + bubbleMarginFor(frameW, frameH)

  const clampAxis = (value: number, extent: number) => {
    const low = inset / extent
    const high = 1 - low
    if (low >= high) return 0.5
    return Math.max(low, Math.min(high, Number.isFinite(value) ? value : high))
  }

  return { x: clampAxis(centre.x, frameW), y: clampAxis(centre.y, frameH) }
}

/**
 * Where a bubble with this normalized centre sits in a `frameW × frameH` frame.
 *
 * Clamps on the way in, which is what lets callers store an out-of-range default
 * (`{1, 1}` — "the bottom-right corner, wherever that works out to be") without
 * defining the margin a second time.
 */
export function bubblePlacementAt(
  frameW: number,
  frameH: number,
  centre: BubbleCentre,
  size: BubbleSize
): BubblePlacement {
  const diameter = bubbleDiameterFor(frameW, frameH, size)
  const safe = clampBubbleCentre(centre, frameW, frameH, diameter)
  const cx = safe.x * frameW
  const cy = safe.y * frameH
  return {
    rect: { x: cx - diameter / 2, y: cy - diameter / 2, width: diameter, height: diameter },
    cx,
    cy,
    radius: diameter / 2
  }
}
