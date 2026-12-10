// The API connectors: official REST APIs, each a venue of its own in the catalog
// (app/assets/connections/api_connectors.json is the source; ./apiConnectorIndex is the
// slice of it the browser needs).
//
// Two kinds, and each reuses an existing, tested route — nothing new is reachable:
//   - KEYLESS public APIs (Wiktionary, OpenAlex, TfL, PokéAPI…): an open-data venue. A
//     widget reads it with ctx.data.http({ url }) through the generic open-HTTP proxy,
//     which already enforces https, SSRF and size limits. Every action was called live
//     before it was listed; test/live/live-apiConnectors.test.ts keeps calling them.
//   - KEYED tools the user owns (Pipedrive, Zendesk, Holded, Vercel…): a service venue
//     read with ctx.data.venueGet through POST /api/connections/services, where
//     server/utils/apiConnectorSpecs.ts attaches the user's credential and allows only
//     the entry's reads. No write of any of these tools is reachable from Nexow.
//
// Each venue's reference doc (docs/<id>/<ID>.md, what the model reads before writing
// code against it) is generated from the same entry.

import { API_CONNECTOR_INDEX, type ApiConnectorEntry } from './apiConnectorIndex'
import { openDataProvider } from './lib/openData'
import { serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider } from './lib/types'

function keylessDescription(e: ApiConnectorEntry): string {
  return `${e.description} Keyless official API: read it with ctx.data.http({ url }) — the endpoints, parameters and a live response sample are in its reference doc (${e.id}/${e.id.toUpperCase()}.md).`
}

function keyedDescription(e: ApiConnectorEntry): string {
  return `${e.description} The user's own ${e.name} account, read-only: ctx.data.venueGet({ provider: '${e.id}', path, params }) — the allowed reads and their parameters are in its reference doc (${e.id}/${e.id.toUpperCase()}.md). history()/subscribe() throw.`
}

export function apiConnectorProvider(e: ApiConnectorEntry): MarketProvider {
  if (!e.ping) return openDataProvider({ id: e.id, name: e.name, description: keylessDescription(e) })
  return serviceRestProvider({ id: e.id, name: e.name, description: keyedDescription(e), ping: e.ping })
}

export const API_CONNECTOR_PROVIDERS: Record<string, MarketProvider> = Object.fromEntries(
  API_CONNECTOR_INDEX.map((e) => [e.id, apiConnectorProvider(e)])
)
