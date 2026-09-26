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

/** The listing for [widgetId], as a useConnections source (see `useSource`). */
export function mobileConnectionsSource(widgetId: string, token: string): () => Promise<Connection[]> {
  return async () => {
    const res = await $fetch<MobileListing>(`/api/mobile/widgets/${encodeURIComponent(widgetId)}/connections`, {
      headers: { authorization: `Bearer ${token}` }
    })
    if (res.undecryptable?.length) {
      console.warn('[nexow] some connection credentials could not be read on this deployment:', res.undecryptable.join(', '))
    }
    return (res.connections ?? [])
      .map(connectionFromMobilePayload)
      .filter((c): c is Connection => c !== null)
  }
}
