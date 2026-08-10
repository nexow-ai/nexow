// Overpass — the keyless query API over OpenStreetMap's raw feature database.
// Service connector; widgets query it via ctx.data.http().
//
// Sibling of nominatim, and the other half of the OSM story: Nominatim answers "where
// is this ONE place", Overpass answers "give me EVERY place matching this filter in
// this area" — every hospital in a city, every border crossing, every embassy, the
// outline of a building. That is the layer a map widget usually needs and had no way
// to get: without it, drawing anything beyond a basemap meant hard-coding coordinates.
//
// Overpass QL does not fit in a query string for anything non-trivial, which is why
// this venue depends on ctx.data.http's POST support.

import { openDataProvider } from './lib/openData'

export const overpass = openDataProvider({
  id: 'overpass',
  name: 'Overpass (OpenStreetMap)',
  description:
    'Overpass API — query OpenStreetMap\'s raw feature database: every node/way/relation matching a tag filter inside an area (hospitals, embassies, borders, rail lines, building outlines, coastlines). Keyless via ctx.data.http() POST against https://overpass-api.de/api/interpreter with method: \'POST\', body: <Overpass QL>, headers: { \'content-type\': \'text/plain\' }, and timeoutMs: 30000. ALWAYS start the query with [out:json][timeout:25]; and end with `out center;` (not `out geom;`) unless you truly need full geometry — `out center` returns one lat/lon per feature and keeps the response small enough to load. Bound every query to a bbox or area; an unbounded planet query will time out. Fair-use endpoint: cache results (cacheSeconds) and do not poll. Use nominatim to turn a place NAME into the bbox you query here.'
})
