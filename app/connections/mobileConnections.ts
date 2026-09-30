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
        : 'Verify your authenticator code in the Nexow app to unlock your connections'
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

/** The listing for [widgetId], as a useConnections source (see `useSource`). */
export function mobileConnectionsSource(widgetId: string, token: string): () => Promise<Connection[]> {
  return async () => {
    let res: MobileListing
    try {
      res = await $fetch<MobileListing>(`/api/mobile/widgets/${encodeURIComponent(widgetId)}/connections`, {
        headers: { authorization: `Bearer ${token}` }
      })
    } catch (error) {
      const stepUp = stepUpOf(error)
      throw stepUp ? new MobileStepUpError(stepUp) : error
    }
    if (res.undecryptable?.length) {
      console.warn('[nexow] some connection credentials could not be read on this deployment:', res.undecryptable.join(', '))
    }
    return (res.connections ?? [])
      .map(connectionFromMobilePayload)
      .filter((c): c is Connection => c !== null)
  }
}
