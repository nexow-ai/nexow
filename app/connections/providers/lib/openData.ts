// Shared thin adapter for open / public data service connectors.
// These are SERVICE venues: connect stores credentials (or none), and widgets
// reach the upstream APIs via ctx.data.http() — not market candles.

import type { Candle, DataParams, ProviderSpec } from '~/connections/contract'
import type { MarketProvider, ValidateResult } from './types'

const NOT_MARKET_DATA =
  'This is an open-data service connector — use ctx.data.http() against its public API, not ctx.data.history()/subscribe().'

export interface OpenDataProviderOpts {
  id: string
  name: string
  description: string
  /** When true, connect requires a non-empty apiKey (Wave B free-key APIs). */
  requiresKey?: boolean
  /** Optional connect-time ping; throw a human-readable Error on failure. */
  validate?: (input: { apiKey: string; meta: Record<string, string> }) => Promise<ValidateResult>
  /**
   * A real time series, as candles — opt in, and a significant promise.
   *
   * Most open-data venues have none: they are request/response APIs a widget queries with
   * ctx.data.http(), and `fetchHistory` correctly refuses. A few publish something that IS
   * a series (an ECB fixing per business day, hourly temperatures, daily pageviews), and
   * for those this unlocks the whole processor catalog — which is what lets a BOT watch
   * something other than a crypto pair (see ~/connections/providers/lib/openSeries).
   *
   * Implementing it makes the venue eligible for ~/bots/keylessProviders, so it carries
   * that list's contract: it must fetch the upstream DIRECTLY with an absolute URL. A
   * relative `/api/connections/<venue>` proxy call cannot resolve in the Nitro task that
   * runs bots and throws on every tick — the exact hazard that list exists to keep out.
   * Eligibility is confirmed by test/live/live-serverside.test.ts against the real API,
   * never by reading the code.
   */
  history?: (params: DataParams) => Promise<Candle[]>
  /** Model-facing addressing spec. Required alongside `history`: it is how codegen learns
   *  what a symbol looks like for a venue whose "symbols" are coordinates, article titles
   *  or magnitude filters rather than tickers — and the live bot guard reads
   *  `symbolExamples[0]` to know what to ask this venue for. */
  spec?: ProviderSpec
}

/** Build a minimal MarketProvider that registers the venue as available. */
export function openDataProvider(opts: OpenDataProviderOpts): MarketProvider {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    ...(opts.spec ? { spec: opts.spec } : {}),
    requiresKey: opts.requiresKey ?? false,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    validate: opts.validate,
    // Venues WITHOUT a series keep refusing, loudly and by default — that refusal is what
    // stops a widget (or a bot) from silently charting nothing.
    fetchHistory: opts.history
      ? (params: DataParams): Promise<Candle[]> => opts.history!(params)
      : (_params: DataParams): Promise<Candle[]> => {
          throw new Error(NOT_MARKET_DATA)
        },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(NOT_MARKET_DATA)
      return () => {}
    }
  }
}

/** Ping a public HTTPS URL through the open-HTTP proxy (avoids CORS). */
export async function pingOpenHttp(url: string): Promise<void> {
  const res = (await $fetch<unknown>('/api/connections/http', {
    method: 'POST',
    body: { url, as: 'json', cacheSeconds: 0 }
  })) as { status?: number }
  if (typeof res?.status === 'number' && res.status >= 400) {
    throw new Error(`Upstream returned HTTP ${res.status}`)
  }
}
