// Browserbase — remote browser sessions for web embeds that cannot be loaded in
// an iframe or reduced to a server-side HTML preview. This is a SERVICE connector:
// it stores the user's Browserbase key so Remote Browser embeds can use their
// own browser provider instead of a Nexow-managed key.

import type { Candle, DataParams } from '~/connections/contract'
import type { MarketProvider } from './lib/types'

const NOT_MARKET_DATA =
  'Browserbase is a web browser service connector — use it through web embeds, not ctx.data.history()/subscribe().'

export const browserbase: MarketProvider = {
  id: 'browserbase',
  name: 'Browserbase',
  description:
    'Remote browser sessions for sites that block normal embeds. Add your Browserbase API key here so Remote Browser embeds use your own provider instead of a Nexow-managed key.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_MARKET_DATA)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_MARKET_DATA)
    return () => {}
  }
}
