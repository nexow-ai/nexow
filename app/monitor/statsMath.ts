// Shared number-crunching for Settings → Performance. Pure, no DOM, no Vue — the
// same helpers feed app-level tails, per-widget rings, and connector latency.

/** Linear-interpolated percentile. `p` is 0–100. Empty in → null. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const clamped = Math.max(0, Math.min(100, p))
  const i = (clamped / 100) * (sorted.length - 1)
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  const a = sorted[lo]!
  if (lo === hi) return a
  return a + (sorted[hi]! - a) * (i - lo)
}

export function avg(values: number[]): number | null {
  if (!values.length) return null
  let s = 0
  for (const v of values) s += v
  return s / values.length
}

export function maxOf(values: number[]): number | null {
  if (!values.length) return null
  return Math.max(...values)
}

export function minOf(values: number[]): number | null {
  if (!values.length) return null
  return Math.min(...values)
}

export function sum(values: number[]): number {
  let s = 0
  for (const v of values) s += v
  return s
}
