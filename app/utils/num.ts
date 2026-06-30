// Numeric coercion guards for venue response mappers. A malformed/partial upstream
// field run through bare Number(...) becomes NaN and silently propagates into
// chart candles, position P/L, account NAV and order quantities. These helpers
// give one missing-value convention (undefined / drop, not silent 0) so bad data
// is dropped at the boundary rather than corrupting downstream math
// (SCALABILITY_FINDINGS #43).

/** Finite number, or undefined when the input coerces to NaN/Infinity. */
export function num(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

/** Finite number, or `fallback` when the input coerces to NaN/Infinity. */
export function numOr(v: unknown, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
