// Travel, sports and work venues read with the user's own credentials, over
// the shared services proxy (POST /api/connections/services →
// server/utils/serviceRest.ts):
//   - Duffel (flight offers: search + reference data; no booking),
//   - FlightAware AeroAPI (flight tracking, airports, schedules),
//   - Football-Data.org (competitions, matches, standings),
//   - GitHub (REST GETs + GraphQL queries), Airtable (bases and records),
//     HubSpot (CRM reads and searches), Microsoft 365 (Graph, app-only).
// All READ-ONLY at the proxy. Widgets read them with ctx.data.venueGet.

import { serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider } from './lib/types'

/** GraphQL answers errors with 200 + { errors } and no data. */
export function checkGraphqlResponse(label: string) {
  return (data: unknown): void => {
    const d = data as { data?: unknown; errors?: { message?: string }[] } | null
    if (d && !d.data && Array.isArray(d.errors) && d.errors.length) {
      throw new Error(`${label}: ${d.errors.map((e) => e.message).filter(Boolean).join('; ') || 'query failed'}`)
    }
  }
}

export const duffel: MarketProvider = serviceRestProvider({
  id: 'duffel',
  name: 'Duffel',
  description:
    "Duffel flight offers (read-only: searches and reference data; nothing is booked or paid). Search: ctx.data.venueGet({ provider: 'duffel', path: '/air/offer_requests', params: { return_offers: 'true', body: JSON.stringify({ data: { slices: [{ origin: 'MAD', destination: 'JFK', departure_date: '2027-01-15' }], passengers: [{ type: 'adult' }], cabin_class: 'economy' } }) } }) → data.offers[{ total_amount, total_currency, owner { name }, slices }]. Reference: '/air/airports' ({ iata_country_code }), '/air/airlines', '/places/suggestions' ({ query }). Test tokens (duffel_test_…) return sandbox airlines.",
  ping: { path: '/air/airlines', params: { limit: 1 } }
})

export const flightaware: MarketProvider = serviceRestProvider({
  id: 'flightaware',
  name: 'FlightAware AeroAPI',
  description:
    "FlightAware AeroAPI v4 (read-only; billed per query by FlightAware). A flight: ctx.data.venueGet({ provider: 'flightaware', path: '/aeroapi/flights/UAL1' }) → flights[{ ident, origin, destination, scheduled_out, estimated_in, status, progress_percent }]. Position: '/aeroapi/flights/<fa_flight_id>/position'. Airport boards: '/aeroapi/airports/KJFK/flights/departures' ({ max_pages: 1 }), '/aeroapi/airports/KJFK/delays'. Operators: '/aeroapi/operators/UAL/flights'. Schedules: '/aeroapi/schedules/<date_start>/<date_end>' ({ origin, destination }).",
  ping: { path: '/aeroapi/account/usage' }
})

export const footballData: MarketProvider = serviceRestProvider({
  id: 'football_data',
  name: 'Football-Data.org',
  description:
    "Football-Data.org v4 (read-only; the free tier covers the top European leagues, 10 calls/min). Matches: ctx.data.venueGet({ provider: 'football_data', path: '/v4/competitions/PL/matches', params: { status: 'SCHEDULED' } }) → matches[{ utcDate, homeTeam { name }, awayTeam { name }, score { fullTime } }]. Standings: '/v4/competitions/PD/standings'. Scorers: '/v4/competitions/SA/scorers'. Today: '/v4/matches'. Team: '/v4/teams/<id>/matches'. Codes: PL, PD, SA, BL1, FL1, CL, ELC, DED, PPL, EC, WC.",
  ping: { path: '/v4/competitions', params: { areas: 2077 } }
})

export const github: MarketProvider = serviceRestProvider({
  id: 'github',
  name: 'GitHub',
  description:
    "GitHub with the user's token (read-only: any REST GET plus GraphQL queries; mutations refused). ctx.data.venueGet({ provider: 'github', path: '/repos/<owner>/<repo>/pulls', params: { state: 'open', per_page: 50 } }). Also '/user/repos', '/repos/<o>/<r>/issues', '/repos/<o>/<r>/commits', '/repos/<o>/<r>/actions/runs', '/notifications', '/search/issues' ({ q }). GraphQL: path '/graphql', params.body = JSON.stringify({ query: '{ viewer { login repositories(first: 20) { nodes { name stargazerCount } } } }' }).",
  ping: { path: '/user' },
  checkResponse: checkGraphqlResponse('GitHub')
})

export const airtable: MarketProvider = serviceRestProvider({
  id: 'airtable',
  name: 'Airtable',
  description:
    "Airtable bases with the user's personal access token (read-only; scopes data.records:read + schema.bases:read). Bases: ctx.data.venueGet({ provider: 'airtable', path: '/v0/meta/bases' }). Tables: '/v0/meta/bases/<baseId>/tables'. Records: '/v0/<baseId>/<table name or id>' ({ maxRecords: 100, view, filterByFormula, 'sort[0][field]': 'Date' }) → records[{ id, fields }]; page with offset.",
  ping: { path: '/v0/meta/whoami' }
})

export const hubspot: MarketProvider = serviceRestProvider({
  id: 'hubspot',
  name: 'HubSpot',
  description:
    "HubSpot CRM with a private-app token (read-only; give it crm.objects.*.read scopes). Lists: ctx.data.venueGet({ provider: 'hubspot', path: '/crm/v3/objects/deals', params: { limit: 100, properties: 'dealname,amount,dealstage,closedate' } }) → results[{ id, properties }]; page with after. Search (POST read): path '/crm/v3/objects/contacts/search', params.body = JSON.stringify({ filterGroups: [{ filters: [{ propertyName: 'createdate', operator: 'GTE', value: '2026-11-01' }] }], limit: 100 }). Pipelines: '/crm/v3/pipelines/deals'. Owners: '/crm/v3/owners'.",
  ping: { path: '/account-info/v3/details' }
})

export const microsoft365: MarketProvider = serviceRestProvider({
  id: 'microsoft365',
  name: 'Microsoft 365',
  description:
    "Microsoft 365 through Microsoft Graph with the user's own Entra app (app-only; read-only GETs under /v1.0). There is no signed-in user, so address people by id or email: ctx.data.venueGet({ provider: 'microsoft365', path: '/v1.0/users/ana@contoso.com/messages', params: { $top: 25, $select: 'subject,from,receivedDateTime' } }). Calendar: '/v1.0/users/<upn>/calendarView' ({ startDateTime, endDateTime }). Files: '/v1.0/users/<upn>/drive/root/children', '/v1.0/sites/<id>/drive/root/children'. Directory: '/v1.0/users', '/v1.0/groups'. Excel: '/v1.0/users/<upn>/drive/items/<id>/workbook/worksheets/<name>/usedRange'. Needs admin-consented application permissions such as User.Read.All, Mail.Read, Calendars.Read, Files.Read.All.",
  ping: { path: '/v1.0/users', params: { $top: 1, $select: 'id' } }
})

export const WORK_TRAVEL_PROVIDERS = { duffel, flightaware, football_data: footballData, github, airtable, hubspot, microsoft365 }
