// LMAX Exchange — FX, metals and index venue (LMAX Group). Keyless public market
// data via the LMAX Public Data API (browser-direct, no key, no proxy); keyed
// trading + account state via the LMAX Account API through the Nitro proxy (the
// secret signs server-side, so the direct toggle stays locked off). Live candles
// are synthesized from the public TICKER stream; LMAX exposes no OHLC history over
// HTTP, so charts build forward from connect time. See ./lib/lmaxApi for the shared
// transport + mappers (LMAX Digital is the same APIs on the crypto host).
//
// WHAT "KEYLESS PUBLIC DATA" ACTUALLY BUYS YOU HERE — the honest version, because
// the previous description oversold it (verified live 2026-08-02):
//   - The public-data host carries exactly FIVE instruments, not the FX book:
//     eur-usd, usd-jpy, xau-usd, xti-usd, uk100. `gbp-usd` used to be advertised
//     in symbolExamples and 404s — the model charted a symbol that does not exist.
//   - All five are SESSION-BOUND. Outside trading hours (weekends especially) the
//     ticker answers 204 No Content and the TICKER stream is silent, so there is
//     nothing to chart at all; the adapter now reports that instead of rendering
//     blank (see LmaxDataError in ./lib/lmaxApi).
// LMAX Digital's crypto instruments have neither limitation — prefer it for a demo
// that must show data at any hour. test/live/live-markets.test.ts pins both facts.

import { LMAX_FX_HOST, LMAX_INTERVALS, makeLmaxProvider } from './lib/lmaxApi'
import type { MarketProvider } from './lib/types'

export const lmax: MarketProvider = makeLmaxProvider({
  id: 'lmax',
  name: 'LMAX Exchange',
  description:
    'FX, metals and index market data, plus trading and account state, via the LMAX APIs. The keyless public feed carries only five instruments (eur-usd, usd-jpy, xau-usd, xti-usd, uk100) and quotes only while their trading session is open — it is silent on weekends. There is no OHLC history endpoint: charts build forward from live ticks.',
  host: LMAX_FX_HOST,
  defaultSymbol: 'eur-usd',
  spec: {
    symbolFormat: 'lowercase hyphen instrument id (slash pairs also accepted)',
    // Every entry is verified against the live /v1/instruments list by
    // test/live/live-markets.test.ts — this host carries nothing else.
    symbolExamples: ['eur-usd', 'usd-jpy', 'xau-usd', 'xti-usd', 'uk100'],
    intervals: LMAX_INTERVALS
  }
})
