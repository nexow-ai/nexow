// Where the mobile widget frame's connections come from.
//
// The phone's WebView loads /embed/w/<id> with a Bearer token and nothing else:
// no cookie, so no replicated `connection` docs and no vault cache to join them
// with. /api/mobile/widgets/<id>/connections does that join server-side, scoped
// to the venues the widget names (see server/utils/mobileConnections.ts); this
// turns its answer into the Connection records useConnections holds, so the
// widget bridge, the provider adapters and the credentialsUnavailable refusal
// all run unchanged.

import { normalizeConnection, type Connection } from '~/connections/connectionTypes'
import { PROVIDERS } from '~/connections'
import type { MarketProvider } from '~/connections/providers/lib/types'
import { errorDetail, errorStatus, mobileDiag } from '~/connections/mobileDiagnostics'

interface MobileListing {
  connections?: unknown[]
  undecryptable?: string[]
}

/** One joined record → a Connection, or null when it cannot be one. */
export function connectionFromMobilePayload(raw: unknown): Connection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.id !== 'string' || !rec.id || typeof rec.venueId !== 'string' || !rec.venueId) return null
  const credentials = rec.credentials && typeof rec.credentials === 'object' && !Array.isArray(rec.credentials)
    ? (rec.credentials as Record<string, string>)
    : {}
  const conn = normalizeConnection({ ...(rec as unknown as Connection), credentials })
  if (rec.credentialsUnavailable === true) conn.credentialsUnavailable = true
  else delete conn.credentialsUnavailable
  return conn
}

/**
 * Raised when the worker refused the listing for want of the account's second
 * factor (`{ stepUp: 'mfa' | 'enrol' }` — the route and the vault step-up
 * middleware both answer that shape). The connections exist; this session may
 * not read them yet. Its message is what the widget shows in place of the
 * misleading "Connect <venue>", and the app offers the code prompt natively.
 */
export class MobileStepUpError extends Error {
  readonly stepUp: string

  constructor(stepUp: string) {
    super(
      stepUp === 'enrol'
        ? 'Set two-factor authentication up again to unlock your connections'
        : 'Verify your authenticator code to unlock your connections'
    )
    this.name = 'MobileStepUpError'
    this.stepUp = stepUp
  }
}

function stepUpOf(error: unknown): string | null {
  const e = error as { statusCode?: number, data?: { data?: { stepUp?: unknown }, stepUp?: unknown } } | null
  if (e?.statusCode !== 403) return null
  // ofetch's `data` is the error body; h3 nests createError's `data` inside it.
  const stepUp = e.data?.data?.stepUp ?? e.data?.stepUp
  return typeof stepUp === 'string' ? stepUp : null
}

/**
 * Fill in the accounts of a connection the phone saved without them.
 *
 * The web checks a key with its venue's `validate` before saving, and for a
 * multi-account venue that check is ALSO how the accounts are found: an FXCM, Saxo,
 * Interactive Brokers or Tastytrade connection made on the web carries `accounts`,
 * and every adapter that addresses an account reads `meta.accountId` from them. The
 * app mirrors only a few validators (OANDA, Alpaca, Finnhub, Twelve Data); any other
 * venue it saves `unverified` with no accounts, and in the frame each of those
 * adapters then threw "account not resolved — reconnect the provider" — a reconnect
 * from the phone produced the same record again.
 *
 * So the frame runs the web's own `validate` for such a record, in this page, with
 * the credentials the listing just handed it — exactly the check addConnection runs
 * — and keeps what it finds in memory for the life of the frame. Nothing is written
 * back. A check that fails leaves the record as it was: the adapter's own error is
 * then the most precise thing the widget can say.
 */
export async function resolveMissingAccounts(
  connections: Connection[],
  providers: Record<string, MarketProvider | undefined> = PROVIDERS
): Promise<Connection[]> {
  return Promise.all(connections.map(async (conn) => {
    const provider = providers[conn.venueId]
    if (!provider?.multiAccount || !provider.validate) return conn
    if (conn.accounts?.length || conn.credentialsUnavailable) return conn
    if (!Object.keys(conn.credentials).length) return conn
    const meta: Record<string, string> = { ...conn.credentials }
    if (conn.environment) meta.environment = conn.environment === 'demo' ? 'practice' : 'live'
    try {
      const resolved = await provider.validate({ apiKey: conn.credentials.apiKey ?? '', meta })
      const accounts = resolved.accounts ?? []
      mobileDiag({ step: 'accounts', ok: accounts.length > 0, venue: conn.venueId, count: accounts.length })
      if (!accounts.length) return conn
      return {
        ...conn,
        accounts,
        defaultAccountId: accounts[0]!.id,
        environment: resolved.environment ? (resolved.environment === 'live' ? 'live' : 'demo') : conn.environment
      }
    } catch (error) {
      mobileDiag({
        step: 'accounts',
        ok: false,
        venue: conn.venueId,
        status: errorStatus(error),
        detail: errorDetail(error)
      })
      return conn
    }
  }))
}

/** The listing for [widgetId], as a useConnections source (see `useSource`). */
export function mobileConnectionsSource(widgetId: string, token: string | (() => string)): () => Promise<Connection[]> {
  return async () => {
    let res: MobileListing
    try {
      // Read per call: an installed widget outlives many token refreshes.
      const bearer = typeof token === 'function' ? token() : token
      res = await $fetch<MobileListing>(`/api/mobile/widgets/${encodeURIComponent(widgetId)}/connections`, {
        headers: { authorization: `Bearer ${bearer}` }
      })
    } catch (error) {
      const stepUp = stepUpOf(error)
      mobileDiag({
        step: 'listing',
        ok: false,
        status: errorStatus(error),
        detail: stepUp ? `step-up required (${stepUp})` : errorDetail(error)
      })
      throw stepUp ? new MobileStepUpError(stepUp) : error
    }
    if (res.undecryptable?.length) {
      console.warn('[nexow] some connection credentials could not be read on this deployment:', res.undecryptable.join(', '))
    }
    const connections = (res.connections ?? [])
      .map(connectionFromMobilePayload)
      .filter((c): c is Connection => c !== null)
    mobileDiag({
      step: 'listing',
      ok: true,
      status: 200,
      count: connections.length,
      venues: connections.map((c) => c.venueId),
      // How many came back without their secret — the state the bridge refuses.
      detail: connections.some((c) => c.credentialsUnavailable)
        ? `${connections.filter((c) => c.credentialsUnavailable).length} without readable credentials`
        : undefined
    })
    return resolveMissingAccounts(connections)
  }
}
