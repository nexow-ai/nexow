// LMAX Exchange — FX, metals and index market data via the keyless LMAX Public
// Data API (browser-direct, no key, no proxy). Live candles are synthesized from
// the public TICKER stream; LMAX exposes no OHLC history over HTTP, so charts
// build forward from connect time (true history is FIX / legacy-API only). See
// ./lib/lmaxApi for the shared transport + mappers (LMAX Digital is the same API
// on the crypto host).

import { LMAX_FX_HOST, LMAX_INTERVALS, makeLmaxProvider } from './lib/lmaxApi'
import type { MarketProvider } from './lib/types'

export const lmax: MarketProvider = makeLmaxProvider({
  id: 'lmax',
  name: 'LMAX Exchange',
  description: 'FX, metals and index market data via the keyless LMAX Public Data API.',
  host: LMAX_FX_HOST,
  defaultSymbol: 'eur-usd',
  spec: {
    symbolFormat: 'lowercase hyphen instrument id (slash pairs also accepted)',
    symbolExamples: ['eur-usd', 'gbp-usd', 'usd-jpy', 'xau-usd'],
    intervals: LMAX_INTERVALS
  }
})
