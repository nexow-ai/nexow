// The persistent connection model. A "venue" (OANDA, Binance, …) can hold MANY
// connections — a demo and a live account, several sub-accounts, a data-only key
// alongside a trading key. Each Connection is one saved credential/account set.
//
// The executable provider adapters in ./providers still consume the older
// `ProviderConnection` runtime view ({ providerId, apiKey, meta }). `toRuntimeConn`
// is the single place that maps a stored Connection down to that view, so the
// adapters and the OANDA proxy never need to know about the multi-account model.

import type { ProviderConnection } from './providers'

export type ConnectionScope = 'data' | 'trading' | 'both'
/** Demo/practice vs live/real money. `null` for venues with no such split. */
export type ConnectionEnv = 'demo' | 'live' | null
export type ConnectionStatus = 'active' | 'error' | 'unverified'

/** A single saved account/credential set for one venue. Multiple per venue. */
export interface Connection {
  /** Stable unique id (crypto.randomUUID()); the IndexedDB key. */
  id: string
  /** The venue/provider id — matches MarketProvider.id and the catalog id. */
  venueId: string
  /** User-facing label, e.g. "OANDA demo – main". */
  label: string
  environment: ConnectionEnv
  scope: ConnectionScope
  /** apiKey + any extra secrets (secret/passphrase/…). Never leaves the browser. */
  credentials: Record<string, string>
  /** Resolved sub-account id (e.g. the chosen OANDA account). */
  accountId?: string
  accountLabel?: string
  status: ConnectionStatus
  connectedAt: number
}

/** A sensible default label when the user doesn't provide one (and on migration). */
export function defaultConnectionLabel(venueId: string, env: ConnectionEnv): string {
  const base = venueId.charAt(0).toUpperCase() + venueId.slice(1)
  return env ? `${base} (${env})` : base
}

/**
 * Map a stored Connection to the legacy runtime view the provider adapters and
 * the Nitro OANDA proxy expect. OANDA's proxy keys its base URL off
 * meta.environment in 'practice'|'live', so translate 'demo' -> 'practice' here
 * (the one and only place that translation lives).
 */
export function toRuntimeConn(c: Connection): ProviderConnection {
  const { apiKey, ...extra } = c.credentials
  const meta: Record<string, string> = { ...extra }
  if (c.environment) meta.environment = c.environment === 'demo' ? 'practice' : 'live'
  if (c.accountId) meta.accountId = c.accountId
  return { providerId: c.venueId, apiKey: apiKey ?? '', meta }
}
