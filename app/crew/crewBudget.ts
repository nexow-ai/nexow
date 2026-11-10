// How a crew's output budget is split between its lanes — the widget builder's rule
// (widgetToolLoop: `Math.floor(affordable / width)`, never below a floor) as one
// function both surfaces call, so a crew can never be granted more output in total than
// the balance pays for.

export interface SplitOptions {
  /** Below this a lane would be cut off mid-answer; the split returns 0 instead. */
  floor: number
  /** The most any one lane may get, however large the balance. */
  cap: number
}

/**
 * Output tokens per lane when `outputLeft` must be shared by `width` lanes. Returns 0
 * when an even share would land under `floor` — the caller then runs a smaller crew or
 * none at all, rather than a crew of lanes that all stop mid-sentence.
 */
export function splitAffordable(outputLeft: number, width: number, opts: SplitOptions): number {
  if (width <= 0) return 0
  if (!Number.isFinite(outputLeft)) return opts.cap
  const share = Math.floor(Math.max(0, outputLeft) / width)
  if (share < opts.floor) return 0
  return Math.min(share, opts.cap)
}

/** The widest crew the budget can fund at `floor` per lane, capped at `max`. */
export function affordableWidth(outputLeft: number, max: number, floor: number): number {
  if (!Number.isFinite(outputLeft)) return max
  if (floor <= 0) return max
  return Math.max(0, Math.min(max, Math.floor(Math.max(0, outputLeft) / floor)))
}
