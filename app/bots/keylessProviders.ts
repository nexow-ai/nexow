// The venues a bot may read from in Tier 1 — keyless, public-data
// only. This is the single source of truth shared by the server runtime (which
// calls fetchHistory) and the codegen prompt (which offers only these venues), so
// the two can never drift (mirrors the symmetric codegen/runtime rule connectors
// already follow).
//
// Tier 1 stays keyless on purpose: a bot runs in the cloud with no browser
// tab, so anything requiring the user's secret would mean persisting keys
// server-side — the first break of the local-first invariant, deferred to Tier 2.
// Only venues whose fetchHistory hits the public API DIRECTLY (no Nitro proxy,
// which uses a relative URL that wouldn't resolve server-side) belong here.

import { binance } from '~/connections/providers/binance'
import type { MarketProvider } from '~/connections/providers/lib/types'

export const KEYLESS_PROVIDERS: Record<string, MarketProvider> = {
  binance
}

export const KEYLESS_PROVIDER_IDS = Object.keys(KEYLESS_PROVIDERS)

/** Whether a provider id is allowed as a bot data source. */
export function isKeylessProvider(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(KEYLESS_PROVIDERS, id)
}
