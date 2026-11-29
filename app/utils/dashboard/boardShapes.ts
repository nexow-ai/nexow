// SVG outlines for the board's closed shapes, inset by `pad` inside a w×h box. One
// function for the live canvas (px) and the shared view (a 100×100 viewBox).
import type { BoardElementKind } from '~/utils/dashboard/boardElement'

const f = (n: number) => Math.round(n * 10) / 10

/** Path data for `kind`, or null when it isn't a shape. A cylinder returns two
 *  sub-paths: the body, then the front rim of its top. */
export function shapePath(kind: BoardElementKind, w: number, h: number, pad: number): string | null {
  const x0 = pad
  const y0 = pad
  const x1 = Math.max(x0 + 1, w - pad)
  const y1 = Math.max(y0 + 1, h - pad)
  const iw = x1 - x0
  const ih = y1 - y0
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  const poly = (pts: Array<[number, number]>) => `M${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(' L')} Z`
  switch (kind) {
    case 'rect': {
      const r = Math.min(8, iw / 2, ih / 2)
      return `M${f(x0 + r)},${f(y0)} H${f(x1 - r)} A${f(r)},${f(r)} 0 0 1 ${f(x1)},${f(y0 + r)} V${f(y1 - r)} A${f(r)},${f(r)} 0 0 1 ${f(x1 - r)},${f(y1)} H${f(x0 + r)} A${f(r)},${f(r)} 0 0 1 ${f(x0)},${f(y1 - r)} V${f(y0 + r)} A${f(r)},${f(r)} 0 0 1 ${f(x0 + r)},${f(y0)} Z`
    }
    case 'ellipse':
      return `M${f(x0)},${f(cy)} A${f(iw / 2)},${f(ih / 2)} 0 1 1 ${f(x1)},${f(cy)} A${f(iw / 2)},${f(ih / 2)} 0 1 1 ${f(x0)},${f(cy)} Z`
    case 'diamond':
      return poly([[cx, y0], [x1, cy], [cx, y1], [x0, cy]])
    case 'triangle':
      return poly([[cx, y0], [x1, y1], [x0, y1]])
    case 'hexagon': {
      const k = Math.min(iw * 0.25, ih * 0.5)
      return poly([[x0 + k, y0], [x1 - k, y0], [x1, cy], [x1 - k, y1], [x0 + k, y1], [x0, cy]])
    }
    case 'parallelogram': {
      const k = iw * 0.18
      return poly([[x0 + k, y0], [x1, y0], [x1 - k, y1], [x0, y1]])
    }
    case 'cylinder': {
      const rx = iw / 2
      const ry = Math.min(ih * 0.15, iw * 0.2, 24)
      const top = y0 + ry
      const bottom = y1 - ry
      const body = `M${f(x0)},${f(top)} A${f(rx)},${f(ry)} 0 0 1 ${f(x1)},${f(top)} V${f(bottom)} A${f(rx)},${f(ry)} 0 0 1 ${f(x0)},${f(bottom)} Z`
      const rim = `M${f(x0)},${f(top)} A${f(rx)},${f(ry)} 0 0 0 ${f(x1)},${f(top)}`
      return `${body} ${rim}`
    }
    default:
      return null
  }
}

/** A pen stroke through `points` (x,y fractions of the box) scaled to w×h, smoothed
 *  with a quadratic through each point's midpoint to the next. Empty with < 2 points. */
export function strokePath(points: readonly number[] | undefined, w: number, h: number): string {
  if (!points || points.length < 4) return ''
  const x = (i: number) => points[2 * i]! * w
  const y = (i: number) => points[2 * i + 1]! * h
  const n = points.length / 2
  let d = `M${f(x(0))},${f(y(0))}`
  for (let i = 1; i < n - 1; i++) d += ` Q${f(x(i))},${f(y(i))} ${f((x(i) + x(i + 1)) / 2)},${f((y(i) + y(i + 1)) / 2)}`
  return `${d} L${f(x(n - 1))},${f(y(n - 1))}`
}
