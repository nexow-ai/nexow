// Numeric coercion guards for venue response mappers. A malformed/partial upstream
// field run through bare Number(...) becomes NaN and silently propagates into
// chart candles, position P/L, account NAV and order quantities. These helpers
// give one missing-value convention (undefined / drop, not silent 0) so bad data
// is dropped at the boundary rather than corrupting downstream math
// (SCALABILITY_FINDINGS #43).

import type { Candle } from './widgetContract'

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

/**
 * Build a Candle from raw fields, or null when time or any OHLC value is
 * non-finite (so the caller can drop it from the series). Volume defaults to 0 —
 * a missing volume means "no trades", which is meaningful, unlike a missing price.
 */
export function toCandle(raw: {
  time: unknown
  open: unknown
  high: unknown
  low: unknown
  close: unknown
  volume?: unknown
}): Candle | null {
  const time = num(raw.time)
  const open = num(raw.open)
  const high = num(raw.high)
  const low = num(raw.low)
  const close = num(raw.close)
  if (time === undefined || open === undefined || high === undefined || low === undefined || close === undefined) {
    return null
  }
  return { time, open, high, low, close, volume: numOr(raw.volume, 0) }
}
