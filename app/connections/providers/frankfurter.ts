// Frankfurter — keyless ECB FX rates. Service connector for widgets (ctx.data.http),
// AND a bot data source: the daily fixings are a genuine time series, so `fetchHistory`
// serves them as candles and every processor works on them (see lib/openSeries).

import type { Candle, DataParams } from '~/connections/contract'
import { openDataProvider } from './lib/openData'
import { boundedLimit, flatCandles, getJson, isoDay, tail } from './lib/openSeries'

/** How far back to ask for. The ECB fixes once per BUSINESS day, so a calendar window has
 *  to be ~1.5× the candles wanted before weekends and holidays are accounted for. */
const DAYS_PER_CANDLE = 1.6
const MAX_CANDLES = 500

/**
 * Split an FX pair into base and quote.
 *
 * `EURUSD` means "the price of one EUR in USD", so base=EUR, symbols=USD — the direction
 * matters and getting it backwards yields a plausible-looking chart of the reciprocal.
 * Accepts `EURUSD`, `EUR/USD` and `eur-usd`.
 */
export function parseFxPair(symbol: string): { base: string; quote: string } | null {
  const s = String(symbol || '').trim().toUpperCase()
  const delimited = s.match(/^([A-Z]{3})[/\-_ ]([A-Z]{3})$/)
  if (delimited) return { base: delimited[1]!, quote: delimited[2]! }
  const joined = s.match(/^([A-Z]{3})([A-Z]{3})$/)
  if (joined) return { base: joined[1]!, quote: joined[2]! }
  return null
}

interface FrankfurterSeries {
  rates?: Record<string, Record<string, number>>
}

async function frankfurterHistory(params: DataParams): Promise<Candle[]> {
  const pair = parseFxPair(params.symbol)
  if (!pair) {
    throw new Error(`Frankfurter needs a currency pair like EURUSD or EUR/USD (got "${params.symbol}")`)
  }
  const limit = boundedLimit(params.limit, 90, MAX_CANDLES)
  const days = Math.ceil(limit * DAYS_PER_CANDLE) + 5
  const url = `https://api.frankfurter.dev/v1/${isoDay(days)}..${isoDay(0)}`
    + `?base=${encodeURIComponent(pair.base)}&symbols=${encodeURIComponent(pair.quote)}`
  const json = await getJson<FrankfurterSeries>(url)
  const rates = json.rates ?? {}
  const points = Object.entries(rates)
    .map(([day, quotes]) => ({ time: Date.parse(`${day}T00:00:00Z`), value: Number(quotes?.[pair.quote]) }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value))
  if (!points.length) {
    // An unknown currency is not an error at the HTTP layer — Frankfurter answers 200 with
    // an empty `rates`, which would otherwise reach a processor as "no data yet" forever.
    throw new Error(`Frankfurter has no rates for ${pair.base}/${pair.quote} — check both are ECB currencies (no crypto).`)
  }
  // One published fixing per day: open = high = low = close. See flatCandles on why a
  // spread is not invented here.
  return tail(flatCandles(points), limit)
}

export const frankfurter = openDataProvider({
  id: 'frankfurter',
  name: 'Frankfurter',
  description:
    'Free ECB foreign-exchange reference rates (one fixing per business day — not a live ticker, no crypto). '
    + 'Chartable and bot-watchable via ctx.data.history({ provider: "frankfurter", symbol: "EURUSD", interval: "1d" }) — '
    + 'symbol is a 3+3 currency pair (EURUSD, GBP/JPY) and the series is DAILY whatever interval is asked for. '
    + 'Also keyless via ctx.data.http() against https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP, '
    + 'historical /v1/<YYYY-MM-DD>, time series /v1/<from>..<to>.',
  history: frankfurterHistory,
  spec: {
    symbolFormat: 'FX pair, base then quote — concatenated (EURUSD) or delimited (EUR/USD). ECB fiat currencies only, no crypto.',
    symbolExamples: ['EURUSD', 'GBPUSD', 'USDJPY', 'EURGBP'],
    // Daily whatever is asked for: the ECB publishes ONE fixing per business day, and
    // offering an intraday interval would promise a granularity that does not exist.
    intervals: ['1d']
  }
})
