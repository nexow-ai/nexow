// ACLED (Armed Conflict Location & Event Data) — the academic-grade conflict and
// political-violence dataset: every recorded event with coordinates, date, actors,
// event type and fatalities, worldwide, back to 1997.
//
// Keyed, not keyless, which is why this is a venueRestProvider rather than an
// openDataProvider: ctx.data.http() deliberately attaches NO credentials, so a keyed
// venue can only be read through its own Nitro proxy, where the user's key is applied
// server-side. Registration is free.
//
// This is the venue that answers the class of request Wikidata answers only partially:
// Wikidata has the notable incidents someone wrote an article about, ACLED has the
// systematic record. Together they cover "map every conflict event" properly.

import { venueRestProvider } from './lib/venueRest'

interface AcledResponse {
  success?: boolean
  error?: { message?: string }[] | { message?: string }
}

export const acled = venueRestProvider({
  id: 'acled',
  name: 'ACLED',
  description:
    "ACLED (Armed Conflict Location & Event Data) — systematically coded political violence, conflict and protest events worldwide since 1997: coordinates, date, event/sub-event type, actors, location names and fatalities. Register free at acleddata.com for a key, then read via ctx.data.venueGet({ provider: 'acled', path: '/acled/read', params: { country: 'Spain', event_date: '2020-01-01|2024-12-31', event_date_where: 'BETWEEN', limit: 5000 } }) — the key is attached server-side. Rows carry latitude/longitude as strings, so Number() them before plotting. Use `limit: 0` for everything a filter matches, and always filter by country/region and date — an unfiltered read is millions of rows. Prefer this over wikidata when the request is about conflict/violence data specifically and completeness matters.",
  proxyRoute: 'acled',
  ping: { path: '/acled/read', params: { limit: 1 } },
  checkPingResponse(data) {
    const res = data as AcledResponse
    // ACLED answers 200 with { success: false, error: [...] } for a bad key rather
    // than a 401, so the transport-level check in the proxy never fires — same
    // reason Guardian needs its own response check.
    if (res?.success === false) {
      const err = Array.isArray(res.error) ? res.error[0] : res.error
      throw new Error(err?.message || 'ACLED rejected the key')
    }
  }
})
