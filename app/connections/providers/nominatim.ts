// Nominatim — OpenStreetMap's keyless geocoder. Service connector; widgets call
// the public REST API via ctx.data.http(). Verified live: GET
// https://nominatim.openstreetmap.org/search?q=Berlin&format=jsonv2 returns
// geocode JSON with Access-Control-Allow-Origin: *. The OSM usage policy is the
// real constraint (max 1 request/second, no bulk geocoding, and requests should
// carry an identifying User-Agent) — the open-HTTP proxy's shared cache absorbs
// most repeat lookups, and its header allowlist lets widgets pass a user-agent,
// so the description bakes both rules into the codegen capability card.

import { openDataProvider } from './lib/openData'

export const nominatim = openDataProvider({
  id: 'nominatim',
  name: 'Nominatim',
  description:
    'OpenStreetMap geocoding — forward and reverse lookup of places and addresses. Keyless via ctx.data.http() against https://nominatim.openstreetmap.org/search?q=…&format=jsonv2 (usage policy: max 1 request/second, cache results, and pass an identifying user-agent header).'
})
