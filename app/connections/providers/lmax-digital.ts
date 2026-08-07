// LMAX Digital — institutional crypto spot venue (LMAX Group). Keyless public
// market data via the LMAX Public Data API (browser-direct, no key, no proxy);
// keyed trading + account state via the LMAX Account API through the Nitro proxy
// (the secret signs server-side, so the direct toggle stays locked off). Same APIs
// as LMAX Exchange, pointed at the crypto hosts (london-digital). Live candles are
// synthesized from the public TICKER stream; LMAX exposes no OHLC history over
// HTTP, so charts build forward from connect time. See ./lib/lmaxApi for the shared
// transport + mappers.

import { LMAX_DIGITAL_HOST, LMAX_INTERVALS, makeLmaxProvider } from './lib/lmaxApi'
import type { MarketProvider } from './lib/types'

export const lmaxDigital: MarketProvider = makeLmaxProvider({
  id: 'lmax_digital',
  name: 'LMAX Digital',
  description:
    'Institutional crypto spot market data, plus trading and account state, via the LMAX APIs. The keyless public feed carries ~35 crypto instruments and quotes 24/7 (unlike LMAX Exchange, whose session-bound FX feed goes silent at weekends). There is no OHLC history endpoint: charts build forward from live ticks.',
  host: LMAX_DIGITAL_HOST,
  defaultSymbol: 'btc-usd',
  spec: {
    symbolFormat: 'lowercase hyphen instrument id (slash pairs also accepted)',
    symbolExamples: ['btc-usd', 'eth-usd', 'eth-btc', 'aave-usd'],
    intervals: LMAX_INTERVALS
  }
})
