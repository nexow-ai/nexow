// Shared pieces for ACCOUNT-ONLY venues: platforms Nexow connects to in order to
// read account state (balance, equity, open positions) — the prop-firm platforms
// (TopstepX, MetaApi/MetaTrader, cTrader, TradeLocker, Match-Trader, DXtrade).
// They serve no candle history through these connectors, so history/subscribe
// say so plainly (the tastytrade / Tradovate precedent) instead of faking a chart.

import type { Candle, DataParams } from '~/connections/contract'
import type { ProviderConnection } from './types'

/** fetchHistory / subscribe pair that refuses with a venue-specific message. */
export function noCandles(venue: string): {
  fetchHistory: (params: DataParams, conn: ProviderConnection | null) => Promise<Candle[]>
  subscribe: (
    params: DataParams,
    conn: ProviderConnection | null,
    cb: (c: Candle) => void,
    onError?: (message: string) => void
  ) => () => void
} {
  const message = `${venue} is connected for account monitoring only (balance, equity, open positions) — use a market-data venue for charts.`
  return {
    fetchHistory: () => Promise.reject(new Error(message)),
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(message)
      return () => {}
    }
  }
}

/** The human-readable message of a failed proxy call ($fetch FetchError). */
export function proxyMessage(err: unknown, fallback: string): string {
  const e = err as { statusMessage?: string; data?: { statusMessage?: string; message?: string }; message?: string }
  return e?.data?.statusMessage || e?.statusMessage || e?.data?.message || fallback
}

/** Signed side helper for normalized positions. */
export function sideOf(units: number): 'long' | 'short' | 'flat' {
  return units > 0 ? 'long' : units < 0 ? 'short' : 'flat'
}
