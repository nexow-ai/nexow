// Stacking layers for every canvas box — free widgets, groups, and joins share
// one scale. A raised overlay (maximize / fullscreen / the restore animation)
// always paints above a resting or focused sibling, regardless of type or DOM
// order. Groups used to sit on a private rest layer and render after widgets,
// so a join could cover a fullscreen widget.
//
// Board annotations sit at 5 (under) / 45 (over widgets) / 46 (selected); the
// pick and drop shields are 50. Raised is 48 so a fullscreen box covers the
// annotation layer without eating those shields.

export const CANVAS_BOX_Z = {
  /** Resting box while a sibling is maximized or fullscreen. */
  buried: 8,
  rest: 10,
  active: 30,
  raised: 48,
  dragging: 50
} as const

export function canvasBoxZIndex(opts: {
  dragging?: boolean
  raised?: boolean
  active?: boolean
  /** True when some other canvas box is raised — this one stays underneath. */
  othersRaised?: boolean
}): number {
  if (opts.dragging) return CANVAS_BOX_Z.dragging
  if (opts.raised) return CANVAS_BOX_Z.raised
  if (opts.othersRaised) return CANVAS_BOX_Z.buried
  if (opts.active) return CANVAS_BOX_Z.active
  return CANVAS_BOX_Z.rest
}
