// Claude (Anthropic) — the AI tab's first venue, and the odd one out: its key is
// NOT a stored Connection. It is the BYOK codegen key (~/composables/codegen/
// useApiKey — private mode, browser → api.anthropic.com), so the venue's detail view
// hosts those controls (ConnectionsClaudeKeySettings) instead of the add-connection
// form, and no validate() runs here: the panel's own Test button checks the key.
// Registered so the catalog lists the venue as available.

import type { Candle, DataParams } from '~/connections/contract'
import type { MarketProvider } from './lib/types'

const NOT_DATA =
  'Claude is the AI provider Nexow generates with — its key is the codegen key, not a data source; there is no ctx.data surface for it.'

export const anthropic: MarketProvider = {
  id: 'anthropic',
  name: 'Claude',
  description: 'Your own Anthropic API key for Claude — runs widget, wire and Copilot generation privately from this browser.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_DATA)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_DATA)
    return () => {}
  }
}
