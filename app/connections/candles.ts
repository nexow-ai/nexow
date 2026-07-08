// toCandle — build a normalized Candle from a venue's raw OHLCV fields, dropping
// the row (null) when time or any OHLC value is non-finite. Lives in the connector
// layer because only the venue adapters produce candles. (Split out of
// app/utils/num.ts, which keeps the generic num/numOr primitives it builds on.)

import type { Candle } from './contract'
import { num, numOr } from '~/utils/num'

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
