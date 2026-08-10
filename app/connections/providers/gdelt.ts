// GDELT — the keyless global event/news database. Service connector; widgets call the
// public DOC 2.0 / GEO 2.0 APIs via ctx.data.http().
//
// Complements wikidata: Wikidata is curated and slow-moving (an incident appears once
// someone writes the article), GDELT is machine-extracted from world news every 15
// minutes and geocoded. For "what is happening right now, where", GDELT is the source;
// for "the canonical record of what happened", Wikidata is.

import { openDataProvider } from './lib/openData'

export const gdelt = openDataProvider({
  id: 'gdelt',
  name: 'GDELT',
  description:
    'GDELT — worldwide news and event monitoring, machine-extracted and geocoded, updated every 15 minutes, covering every country and 100+ languages. Keyless via ctx.data.http(). Article/tone search: https://api.gdeltproject.org/api/v2/doc/doc?query=<terms>&mode=artlist&format=json&maxrecords=250&timespan=7d (or startdatetime/enddatetime as YYYYMMDDHHMMSS). Map-ready output: the same query with mode=artgeo&format=geojson returns a FeatureCollection you can hand straight to L.geoJSON(). RATE-LIMITED HARD: one request per 5 seconds per IP, answering 429 with plain text (not JSON) — make ONE request per render, always pass cacheSeconds: 3600, never poll, and render res.status === 429 as a visible "rate-limited, try again shortly" state. Use it for live/recent events and news volume over time; use wikidata for the canonical historical record.'
})
