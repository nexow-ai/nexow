// The persistent connection model. A "venue" (OANDA, Binance, …) can hold MANY
// connections, and each connection can hold MANY accounts. The two levels mirror
// how a broker API actually works:
//   - A Connection is one CREDENTIAL — a token + environment. It is the unit of
//     auth. A venue still has many of these (e.g. a practice token AND a live
//     token, which are genuinely separate credentials).
//   - An account is a sub-account that credential can reach. One OANDA token
//     routinely unlocks several accounts (GET /v3/accounts returns them all), so
//     they ride along on the one connection instead of being forced 1:1.
//
// The executable provider adapters in ./providers still consume the older
// `ProviderConnection` runtime view ({ providerId, apiKey, meta }), which targets
// ONE account at a time. `toRuntimeConn(connection, accountId?)` is the single
// place that maps a stored Connection + a chosen account down to that view, so the
// adapters and the OANDA proxy never need to know about the multi-account model.

import type { ProviderConnection } from '~/connections/providers/lib/types'

export type ConnectionScope = 'data' | 'trading' | 'both'
/** Demo/practice vs live/real money. `null` for venues with no such split. */
export type ConnectionEnv = 'demo' | 'live' | null
export type ConnectionStatus = 'active' | 'error' | 'unverified'

/** One sub-account a connection's credential can reach (auto-discovered). */
export interface ConnectionAccount {
  /** Provider account id, e.g. an OANDA "001-001-1234567-001". */
  id: string
  /** Display label — the provider alias when available, else the id. */
  label?: string
  /** Account home currency, when the venue exposes it (enriched at connect). */
  currency?: string
}

/** A single saved credential for one venue. Multiple per venue; each can reach
 *  multiple accounts. */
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
  /** Every account this credential can reach, discovered at connect time. May be
   *  empty for venues with no account concept (e.g. keyless Binance). */
  accounts?: ConnectionAccount[]
  /** Account used when a request names none — defaults to accounts[0]. */
  defaultAccountId?: string
  status: ConnectionStatus
  connectedAt: number
  /** TRANSIENT, never persisted: the record exists and is known to HAVE secrets,
   *  but this device could not read them (cloud vault unreachable / row encrypted
   *  under a different NUXT_SECRETS_KEY, or an undecryptable local device seal).
   *  `credentials` is then `{}` — which is indistinguishable from "no key needed"
   *  unless we say so, and sending it upstream earns a generic 400 that reads like
   *  the venue rejected us. The persistence drivers set this; the runtime refuses
   *  the call (see ~/connections/credentials). */
  credentialsUnavailable?: boolean
}

/** A sensible default label when the user doesn't provide one (and on migration). */
export function defaultConnectionLabel(venueId: string, env: ConnectionEnv): string {
  const base = venueId.charAt(0).toUpperCase() + venueId.slice(1)
  return env ? `${base} (${env})` : base
}

/**
 * Upgrade a possibly-legacy record to the accounts[] shape and guarantee a
 * resolvable default account. Old connections (and the v1->v2 migration) carried
 * a single `accountId`/`accountLabel`; fold those into a one-element accounts list
 * and drop the legacy fields. Idempotent for already-new records.
 */
/** Venue ids that were renamed after connections had been stored under them.
 *  Applied on every read (normalizeConnection) so stored records keep resolving
 *  to the catalog/registry under the new id without a write-migration. */
const RENAMED_VENUE_IDS: Record<string, string> = {
  // Polygon.io rebranded to Massive (api.massive.com) in 2026.
  polygon_io: 'massive'
}

/** The current catalog id for a possibly-renamed venue id (identity otherwise).
 *  Callers that accept a venue id from OLD data (stored widget code, saved params)
 *  route through this so pre-rename references keep resolving. */
export function canonicalVenueId(venueId: string): string {
  return RENAMED_VENUE_IDS[venueId] ?? venueId
}

/** Former ids that now map to `venueId` — used to sweep legacy index rows. */
export function legacyVenueIdsFor(venueId: string): string[] {
  return Object.keys(RENAMED_VENUE_IDS).filter((k) => RENAMED_VENUE_IDS[k] === venueId)
}

export function normalizeConnection(c: Connection): Connection {
  const legacy = c as Connection & { accountId?: string; accountLabel?: string }
  const { accountId, accountLabel, ...rest } = legacy
  rest.venueId = RENAMED_VENUE_IDS[rest.venueId] ?? rest.venueId
  if (rest.accounts && rest.accounts.length) {
    return { ...rest, defaultAccountId: rest.defaultAccountId ?? rest.accounts[0]!.id }
  }
  if (accountId) {
    return { ...rest, accounts: [{ id: accountId, label: accountLabel }], defaultAccountId: accountId }
  }
  return { ...rest, accounts: rest.accounts ?? [] }
}

/**
 * Map a stored Connection (+ an optionally chosen account) to the legacy runtime
 * view the provider adapters and the Nitro OANDA proxy expect. The account
 * defaults to the connection's `defaultAccountId`, then its first account. OANDA's
 * proxy keys its base URL off meta.environment in 'practice'|'live', so translate
 * 'demo' -> 'practice' here (the one and only place that translation lives).
 */
export function toRuntimeConn(c: Connection, accountId?: string): ProviderConnection {
  const { apiKey, ...extra } = c.credentials
  const meta: Record<string, string> = { ...extra }
  if (c.environment) meta.environment = c.environment === 'demo' ? 'practice' : 'live'
  const account = accountId ?? c.defaultAccountId ?? c.accounts?.[0]?.id
  if (account) meta.accountId = account
  const conn: ProviderConnection = { providerId: c.venueId, apiKey: apiKey ?? '', meta }
  // Carry the unreadable-secrets marker onto the runtime view so the one thing
  // holding it (the persistence driver) reaches the one thing that can refuse the
  // request (the host bridge), without every adapter re-deriving it.
  if (c.credentialsUnavailable) conn.credentialsUnavailable = true
  return conn
}
