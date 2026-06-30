// LMAX Digital — institutional crypto spot market data via the keyless LMAX Public
// Data API (browser-direct, no key, no proxy). Same API as LMAX Exchange, pointed
// at the crypto host (london-digital). Live candles are synthesized from the public
// TICKER stream; LMAX exposes no OHLC history over HTTP, so charts build forward
// from connect time (true history / trading is FIX / the Account API). See
// ./lib/lmaxApi for the shared transport + mappers.

import { LMAX_DIGITAL_HOST, LMAX_INTERVALS, makeLmaxProvider } from './lib/lmaxApi'
import type { MarketProvider } from './lib/types'

export const lmaxDigital: MarketProvider = makeLmaxProvider({
  id: 'lmax_digital',
  name: 'LMAX Digital',
  description: 'Institutional crypto spot market data via the keyless LMAX Public Data API.',
  host: LMAX_DIGITAL_HOST,
  defaultSymbol: 'btc-usd',
  spec: {
    symbolFormat: 'lowercase hyphen instrument id (slash pairs also accepted)',
    symbolExamples: ['btc-usd', 'eth-usd', 'eth-btc', 'aave-usd'],
    intervals: LMAX_INTERVALS
  }
})
