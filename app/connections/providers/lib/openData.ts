// Shared thin adapter for open / public data service connectors.
// These are SERVICE venues: connect stores credentials (or none), and widgets
// reach the upstream APIs via ctx.data.http() — not market candles.

import type { Candle, DataParams } from '~/connections/contract'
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
}

/** Build a minimal MarketProvider that registers the venue as available. */
export function openDataProvider(opts: OpenDataProviderOpts): MarketProvider {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: opts.requiresKey ?? false,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    validate: opts.validate,
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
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
  const res = (await $fetch('/api/connections/http', {
    method: 'POST',
    body: { url, as: 'json', cacheSeconds: 0 }
  })) as { status?: number }
  if (typeof res?.status === 'number' && res.status >= 400) {
    throw new Error(`Upstream returned HTTP ${res.status}`)
  }
}
