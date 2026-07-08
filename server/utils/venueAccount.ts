// Fetch a keyed venue's account state server-side with DECRYPTED credentials, for
// the executor to watch (Tier 2, read-only). Calls the venue REST directly — the
// browser proxy route (/api/connections/oanda) uses a relative URL that wouldn't
// resolve inside the scheduled task, and the point of Tier 2 is running with no
// browser. v1 supports OANDA open trades; extend per venue as the cloud-account
// allow-list (app/bots/accountProviders) grows.

import type { OpenTrade } from '~/bots/contract'

export type { OpenTrade }

/** A decrypted cloud connection (from bot_connections + secretBox). */
export interface DecryptedConnection {
  providerId: string
  environment: string | null
  accountId: string | null
  credentials: Record<string, string>
}

const OANDA_HOSTS: Record<string, string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

interface OandaTrade {
  id?: string | number
  instrument?: string
  currentUnits?: string | number
  price?: string | number
  openTime?: string
  unrealizedPL?: string | number
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Fetch the connection's currently-open trades. Throws (caught by the executor)
 *  on an unsupported venue, missing token/account, or an upstream error. */
export async function fetchOpenTrades(conn: DecryptedConnection): Promise<OpenTrade[]> {
  if (conn.providerId !== 'oanda') {
    throw new Error(`Cloud account watching isn't supported for '${conn.providerId}'`)
  }
  const apiKey = conn.credentials.apiKey
  if (!apiKey) throw new Error('Missing OANDA token')
  const accountId = conn.accountId || conn.credentials.accountId
  if (!accountId) throw new Error('OANDA account not resolved')
  const env = conn.environment === 'live' ? 'live' : 'practice'

  const res = await $fetch<{ trades?: OandaTrade[] }>(
    `${OANDA_HOSTS[env]}/v3/accounts/${accountId}/openTrades`,
    { headers: { Authorization: `Bearer ${apiKey}`, 'Accept-Datetime-Format': 'RFC3339' } }
  )
  return (res.trades ?? []).map((t) => ({
    id: String(t.id ?? ''),
    instrument: String(t.instrument ?? ''),
    units: num(t.currentUnits),
    price: num(t.price),
    openTime: String(t.openTime ?? ''),
    unrealizedPL: num(t.unrealizedPL)
  }))
}
