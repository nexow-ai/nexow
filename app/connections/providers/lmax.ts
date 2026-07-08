// LMAX Exchange — FX, metals and index venue (LMAX Group). Keyless public market
// data via the LMAX Public Data API (browser-direct, no key, no proxy); keyed
// trading + account state via the LMAX Account API through the Nitro proxy (the
// secret signs server-side, so the direct toggle stays locked off). Live candles
// are synthesized from the public TICKER stream; LMAX exposes no OHLC history over
// HTTP, so charts build forward from connect time. See ./lib/lmaxApi for the shared
// transport + mappers (LMAX Digital is the same APIs on the crypto host).

import { LMAX_FX_HOST, LMAX_INTERVALS, makeLmaxProvider } from './lib/lmaxApi'
import type { MarketProvider } from './lib/types'

export const lmax: MarketProvider = makeLmaxProvider({
  id: 'lmax',
  name: 'LMAX Exchange',
  description: 'FX, metals and index market data, plus trading and account state, via the LMAX APIs.',
  host: LMAX_FX_HOST,
  defaultSymbol: 'eur-usd',
  spec: {
    symbolFormat: 'lowercase hyphen instrument id (slash pairs also accepted)',
    symbolExamples: ['eur-usd', 'gbp-usd', 'usd-jpy', 'xau-usd'],
    intervals: LMAX_INTERVALS
  }
})
