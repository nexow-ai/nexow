// Zoom and pan for the image viewer (and the editor's canvas): where the content sits in
// its box. Pure, so the gesture maths is tested without pointer events.

import type { Point, Size } from '~/files/imageOps'
import { clamp } from '~/files/imageOps'

/** The content is drawn at `scale`, its top-left corner at (x, y) in box pixels. */
export interface ZoomView { scale: number; x: number; y: number }

/** The scale that fits the content in the box (up or down). */
export function fitScale(box: Size, content: Size): number {
  if (!content.w || !content.h || !box.w || !box.h) return 1
  return Math.min(box.w / content.w, box.h / content.h)
}

/** Never smaller than fit (or 100% for content already smaller than the box), and up to 8×
 *  past whichever is larger — enough to see single pixels of a photo. */
export function zoomLimits(box: Size, content: Size): { min: number; max: number } {
  const fit = fitScale(box, content)
  return { min: Math.min(fit, 1), max: Math.max(fit, 1) * 8 }
}

/** Keep the content on screen: centred on an axis where it is smaller than the box, and
 *  with no gap at an edge where it is larger. */
export function clampView(v: ZoomView, box: Size, content: Size): ZoomView {
  const w = content.w * v.scale
  const h = content.h * v.scale
  const x = w <= box.w ? (box.w - w) / 2 : clamp(v.x, box.w - w, 0)
  const y = h <= box.h ? (box.h - h) / 2 : clamp(v.y, box.h - h, 0)
  return { scale: v.scale, x, y }
}

export function fitView(box: Size, content: Size): ZoomView {
  return clampView({ scale: fitScale(box, content), x: 0, y: 0 }, box, content)
}

/** Zoom to `scale` keeping the content point under `at` (box pixels) where it is. */
export function zoomTo(v: ZoomView, scale: number, at: Point, box: Size, content: Size): ZoomView {
  const { min, max } = zoomLimits(box, content)
  const s = clamp(scale, min, max)
  const k = s / v.scale
  return clampView({ scale: s, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k }, box, content)
}

export function panBy(v: ZoomView, d: Point, box: Size, content: Size): ZoomView {
  return clampView({ scale: v.scale, x: v.x + d.x, y: v.y + d.y }, box, content)
}

/** A wheel event's zoom factor. Trackpad pinches arrive as ctrl+wheel with small deltas,
 *  mouse wheels as large ones; both feel even this way. */
export function wheelFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  return Math.exp(-clamp(px, -200, 200) * (pinch ? 0.01 : 0.002))
}
