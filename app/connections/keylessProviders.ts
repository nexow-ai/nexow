// The keyless venues a server-side job may read history from (the allow-list
// behind `ctx.connections.history` for keyless venues; also the Tier-1 bot source
// list) — keyless, public-data only. This is the single source of truth shared by the server runtime (which
// calls fetchHistory) and the codegen prompt (which offers only these venues), so
// the two can never drift (mirrors the symmetric codegen/runtime rule connectors
// already follow).
//
// Tier 1 stays keyless on purpose: a bot runs in the cloud with no browser
// tab, so anything requiring the user's secret would mean persisting keys
// server-side — the first break of the local-first invariant, deferred to Tier 2.
// Only venues whose fetchHistory hits the public API DIRECTLY (no Nitro proxy,
// which uses a relative URL that wouldn't resolve server-side) belong here.

import { binance } from '~/connections/providers/binance'
import { okx } from '~/connections/providers/okx'
import { bybit } from '~/connections/providers/bybit'
import { hyperliquid } from '~/connections/providers/hyperliquid'
import { jupiter } from '~/connections/providers/jupiter'
import { pancakeswap } from '~/connections/providers/pancakeswap'
import { curveFinance } from '~/connections/providers/curve-finance'
import { polymarket } from '~/connections/providers/polymarket'
import { frankfurter } from '~/connections/providers/frankfurter'
import { openMeteo } from '~/connections/providers/open-meteo'
import { usgsEarthquake } from '~/connections/providers/usgs-earthquake'
import { wikipedia } from '~/connections/providers/wikipedia'
import type { MarketProvider } from '~/connections/providers/lib/types'

// Membership is decided by ONE test, not by reading the code: does fetchHistory
// return real candles when called with no browser and no Nitro route to resolve a
// relative URL? test/live/live-serverside.test.ts asks each of these that question
// against the real venues.
//
// The venues NOT here are excluded on evidence, not suspicion. KuCoin and Kalshi
// both route history through the relative `/api/connections/<venue>` proxy and fail
// server-side with `Failed to parse URL from /api/connections/kucoin` — exactly the
// hazard this list exists to keep out. Adding either would give a bot a data source
// that throws on every tick.
export const KEYLESS_PROVIDERS: Record<string, MarketProvider> = {
  binance,
  okx,
  bybit,
  hyperliquid,
  jupiter,
  pancakeswap,
  curve_finance: curveFinance,
  polymarket,
  // ── beyond markets ──────────────────────────────────────────────────────────
  // These four are not exchanges, and that is the point: for a long time every bot a
  // user could build watched a crypto pair, because those were the only venues serving
  // `Candle[]`. But a candle is only a bucketed number over time, and a daily ECB fixing,
  // an hourly temperature, an hour's earthquakes and a day's pageviews are all exactly
  // that — so the SAME processors work on them unchanged (see
  // ~/connections/providers/lib/openSeries for the two mappings and why `high` is only
  // ever a real measurement).
  //
  // They meet this list's contract the same way the exchanges do: keyless, and fetching
  // the upstream directly with an absolute URL. Confirmed against the real APIs, not by
  // reading the code.
  frankfurter,
  open_meteo: openMeteo,
  usgs_earthquake: usgsEarthquake,
  wikipedia
}

export const KEYLESS_PROVIDER_IDS = Object.keys(KEYLESS_PROVIDERS)

/** Whether a provider id is allowed as a bot data source. */
export function isKeylessProvider(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(KEYLESS_PROVIDERS, id)
}
