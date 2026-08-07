// Geometry for the recorded frame: where the screen goes, where the camera
// bubble goes, and which part of the camera feed is inside the circle.
//
// All of it is arithmetic, deliberately kept out of the draw loop's file so it
// can be tested without a canvas. The loop calls these three functions per frame
// and does nothing else clever.
//
// Two things here exist because of failure modes rather than taste:
//
//   * `containRect` — the output canvas is fixed for the whole recording, because
//     resizing a canvas mid-stream makes encoders drop or stretch frames. When
//     the shared surface changes shape (the window is resized), the screen frame
//     is letterboxed into the fixed canvas instead of the canvas following it.
//   * `cameraSourceRect` — webcams hand back 4:3 or 16:9, never square. Drawing
//     that straight into a circular clip squashes faces, so the source is
//     centre-cropped to a square first.

export type BubbleCorner = 'bottom-right' | 'bottom-left' | 'top-left' | 'top-right'
export type BubbleSize = 'sm' | 'md' | 'lg'

export const BUBBLE_CORNERS: BubbleCorner[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right']
export const BUBBLE_SIZES: BubbleSize[] = ['sm', 'md', 'lg']

/** Diameter as a fraction of the frame's SHORT edge, so a wide screen doesn't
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

/** The next corner in the cycle — the HUD's single "move the bubble" button. */
export function nextCorner(corner: BubbleCorner): BubbleCorner {
  const i = BUBBLE_CORNERS.indexOf(corner)
  return BUBBLE_CORNERS[(i + 1) % BUBBLE_CORNERS.length]!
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

/**
 * The largest centred square inside a camera frame, in source pixels. Feeding
 * this to `drawImage`'s 9-argument form is what keeps the face round.
 */
export function cameraSourceRect(videoW: number, videoH: number): Rect {
  if (videoW <= 0 || videoH <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  const size = Math.min(videoW, videoH)
  return { x: (videoW - size) / 2, y: (videoH - size) / 2, width: size, height: size }
}

export interface BubblePlacement {
  /** Destination square for `drawImage`. */
  rect: Rect
  /** Centre + radius for the circular clip and the ring stroke. */
  cx: number
  cy: number
  radius: number
}

/** Where the bubble sits in a `frameW × frameH` output frame. */
export function bubblePlacement(
  frameW: number,
  frameH: number,
  corner: BubbleCorner,
  size: BubbleSize
): BubblePlacement {
  const short = Math.max(1, Math.min(frameW, frameH))
  // Never let the bubble exceed a third of the frame, however small the frame is.
  const diameter = Math.min(short * BUBBLE_SCALE[size], short / 3)
  const margin = short * BUBBLE_MARGIN

  const left = corner === 'top-left' || corner === 'bottom-left'
  const top = corner === 'top-left' || corner === 'top-right'
  const x = left ? margin : frameW - margin - diameter
  const y = top ? margin : frameH - margin - diameter

  const rect = { x, y, width: diameter, height: diameter }
  return { rect, cx: x + diameter / 2, cy: y + diameter / 2, radius: diameter / 2 }
}
