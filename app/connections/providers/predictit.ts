// PredictIt — US political prediction market. Its public market-data API is
// KEYLESS read-only JSON (marketdata/all + marketdata/markets/{id}), but the
// responses carry NO `Access-Control-Allow-Origin` (probed live 2026-07-29:
// plain GET and OPTIONS both answer without ACAO for our origin), so the
// browser cannot read it directly. Every call therefore rides the generic
// open-HTTP proxy at /api/connections/http — the same SSRF-guarded, cached
// transport behind ctx.data.http() — which keeps this connector real from any
// deployment with zero venue-specific server code.
//
// A contract price is $0–1 (the implied probability, the polymarket shape).
// There is NO history endpoint anywhere in the API, so fetchHistory refuses
// with guidance and `subscribe` polls the current lastTradePrice into flat
// candles bucketed at the requested interval — the chart builds forward from
// connect time (the LMAX seed-forward model, minus the seed).
//
// PredictIt's API terms ask for a 60-SECOND minimum poll cadence and
// attribution; the poll below respects the cadence (baseMs 60_000 — do not
// lower it) and the catalog's notes carry the attribution line.
//
// NO TRADING — the public API is read-only by design (no auth, no order
// endpoints), so this is data-only forever, not just v1.

import type { Candle, DataParams } from '~/connections/contract'
import { num } from '~/utils/num'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ValidateResult } from './lib/types'

const MARKETDATA_BASE = 'https://www.predictit.org/api/marketdata'

/** PredictIt asks API consumers to poll at most once per minute. */
export const PREDICTIT_POLL_MS = 60_000

/** Bucket sizes for the synthesized flat candles (no native granularity — these
 *  just size the live bucket, the LMAX-synth model). */
const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400
}

export const PREDICTIT_INTERVALS = Object.keys(INTERVAL_SECONDS)

/** Resolve an interval string to its bucket length in seconds (default 1h). */
export function predictitIntervalSeconds(interval?: string): number {
  return INTERVAL_SECONDS[(interval || '1h').trim()] ?? INTERVAL_SECONDS['1h']!
}

export interface PredictitSymbol {
  marketId: string
  /** Contract selector: a numeric contract id, a name fragment, or '#index'. */
  contract?: string
}

/** Parse `marketId[:contract]` / `marketId#index`. The market id is numeric (from
 *  predictit.org URLs or /api/marketdata/all); the optional selector picks one
 *  of its contracts (default: the first). Pure — no network. */
export function parsePredictitSymbol(symbol: string): PredictitSymbol {
  const raw = (symbol || '').trim()
  if (!raw) throw new Error('Set a PredictIt market id (from the market URL), e.g. "7589" or "7589:Republican"')
  const m = raw.match(/^(\d+)(?:[:#](.+))?$/)
  if (!m) throw new Error(`"${raw}" is not a PredictIt symbol — use a numeric market id, optionally ":contract" or "#index"`)
  const contract = m[2]?.trim()
  return { marketId: m[1]!, contract: contract || undefined }
}

/** One contract from the marketdata API (prices are dollars, $0–1). */
export interface PredictitContract {
  id?: number
  name?: string
  shortName?: string
  lastTradePrice?: number
  bestBuyYesCost?: number | null
  bestSellYesCost?: number | null
}

/** Pick a contract off a market: numeric selector matches the contract id,
 *  '#n' (passed as 'n' after parse of '#') — a numeric selector that matches no
 *  id falls back to an index; text matches name/shortName case-insensitively
 *  (exact first, then substring); no selector picks the first contract. */
export function pickPredictitContract(contracts: PredictitContract[] | undefined, selector?: string): PredictitContract {
  const list = contracts ?? []
  if (!list.length) throw new Error('PredictIt market has no contracts')
  const sel = selector?.trim()
  if (!sel) return list[0]!
  if (/^\d+$/.test(sel)) {
    const byId = list.find((c) => c.id === Number(sel))
    if (byId) return byId
    const byIndex = list[Number(sel)]
    if (byIndex) return byIndex
    throw new Error(`PredictIt market has no contract id or index ${sel}`)
  }
  const lower = sel.toLowerCase()
  const exact = list.find((c) => c.shortName?.toLowerCase() === lower || c.name?.toLowerCase() === lower)
  if (exact) return exact
  const partial = list.find((c) => c.shortName?.toLowerCase().includes(lower) || c.name?.toLowerCase().includes(lower))
  if (partial) return partial
  const names = list.map((c) => c.shortName || c.name || String(c.id ?? '?'))
  throw new Error(`PredictIt market has no "${sel}" contract (has: ${names.join(', ')})`)
}

/** The price a contract quotes: last trade, falling back to the best buy/sell
 *  midpoint when it has never traded. Undefined when nothing quotes. */
export function predictitContractPrice(c: PredictitContract): number | undefined {
  const last = num(c.lastTradePrice)
  if (last !== undefined && last > 0) return last
  // The best-cost fields are null (not absent) on one-sided books, and
  // Number(null) is 0 — nullish-guard so a missing side never drags the mid down.
  const buy = c.bestBuyYesCost == null ? undefined : num(c.bestBuyYesCost)
  const sell = c.bestSellYesCost == null ? undefined : num(c.bestSellYesCost)
  if (buy !== undefined && sell !== undefined) return (buy + sell) / 2
  return buy ?? sell ?? last
}

/** A polled price becomes a flat candle on its interval bucket (o=h=l=c): the
 *  API serves a point-in-time price, not OHLC, so a probability line is the
 *  honest rendering (polymarket precedent). Null when nothing quotes. */
export function predictitContractToCandle(c: PredictitContract, nowSec: number, intervalSec: number): Candle | null {
  const price = predictitContractPrice(c)
  if (price === undefined) return null
  const time = Math.floor(nowSec / intervalSec) * intervalSec
  return { time, open: price, high: price, low: price, close: price, volume: 0 }
}

const NO_HISTORY =
  'PredictIt exposes only current prices (no history endpoint) — subscribe for live flat candles, or ctx.data.http("https://www.predictit.org/api/marketdata/markets/<id>") for the raw snapshot.'

// --- Network (via the open-HTTP proxy — PredictIt sends no CORS headers) -----
// Not unit-tested (live HTTP); the pure mappers above are.

interface PredictitMarket {
  id?: number
  contracts?: PredictitContract[]
}

async function fetchPredictitMarket(marketId: string): Promise<PredictitMarket> {
  const res = (await $fetch<unknown>('/api/connections/http', {
    method: 'POST',
    // Let the proxy's short cache coalesce the many-widgets-one-market case
    // without ever undercutting the 60s courtesy cadence from one widget.
    body: { url: `${MARKETDATA_BASE}/markets/${encodeURIComponent(marketId)}`, as: 'json', cacheSeconds: 55 }
  })) as { status?: number; data?: PredictitMarket | null }
  if (typeof res?.status === 'number' && res.status >= 400) {
    if (res.status === 404) throw new Error(`No PredictIt market "${marketId}" — ids are numeric, from the market URL`)
    throw new Error(`PredictIt answered HTTP ${res.status}`)
  }
  if (!res?.data || typeof res.data !== 'object') throw new Error('PredictIt returned an unreadable market snapshot')
  return res.data
}

export const predictit: MarketProvider = {
  id: 'predictit',
  name: 'PredictIt',
  description:
    'US political event-contract prices from PredictIt’s free read-only market data API ($0–1 = implied probability). No price history upstream: charts poll the live price (60 s cadence per PredictIt’s terms) into flat candles. Market data from PredictIt.',
  spec: {
    symbolFormat:
      'numeric market id, optionally with a contract selector — "7589", "7589:Republican" (name match), "7589:28361" (contract id), "7589#1" (index). Prices are dollars 0–1 (implied probability).',
    symbolExamples: ['7589', '7589:28361', '7589#0'],
    intervals: PREDICTIT_INTERVALS
  },
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate(): Promise<ValidateResult> {
    // Keyless: prove the marketdata API answers through the proxy. /all is the
    // only id-independent endpoint (market ids churn as markets resolve); the
    // proxy caps and caches the response, so the weight stays server-side.
    const res = (await $fetch<unknown>('/api/connections/http', {
      method: 'POST',
      body: { url: `${MARKETDATA_BASE}/all/`, as: 'json', cacheSeconds: 55 }
    })) as { status?: number }
    if (typeof res?.status === 'number' && res.status >= 400) {
      throw new Error(`PredictIt marketdata answered HTTP ${res.status} — try again shortly`)
    }
    return {}
  },
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NO_HISTORY)
  },
  subscribe(params, _conn, cb, onError) {
    const { marketId, contract } = parsePredictitSymbol(params.symbol)
    const intervalSec = predictitIntervalSeconds(params.interval)
    return pollingSubscribe<Candle>({
      fetchLast: async () => {
        const market = await fetchPredictitMarket(marketId)
        const picked = pickPredictitContract(market.contracts, contract)
        return predictitContractToCandle(picked, Math.floor(Date.now() / 1000), intervalSec) ?? undefined
      },
      onValue: cb,
      baseMs: PREDICTIT_POLL_MS,
      onError
    })
  }
}
