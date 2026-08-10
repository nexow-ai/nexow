// Wikidata — the keyless SPARQL endpoint over Wikipedia's structured knowledge base.
// Service connector; widgets query it via ctx.data.http().
//
// WHY THIS VENUE EXISTS. The registry was full of venues that each answer ONE topic
// (weather, quakes, flights, holidays, FX). Anything outside that set — "map every
// terrorist attack since 2000", "plot every nuclear reactor", "every battle of WWII
// with coordinates and casualties" — had no source at all, so the builder's only
// honest answer was a hand-curated sample list. Wikidata is the general case: nearly
// every notable entity on Earth, with coordinates (P625), dates, counts, participants
// and an image, queryable in one keyless GET. It is the difference between a widget
// that maps 45 incidents someone typed out and one that maps every incident there is.
//
// Verified live: GET https://query.wikidata.org/sparql?query=…&format=json returns
// standard SPARQL-JSON. The endpoint's own limit is a 60s query timeout, which is why
// the description points at ctx.data.http's timeoutMs — the default 10s is enough for
// a narrow query and not for a 25-year sweep.

import { openDataProvider } from './lib/openData'

export const wikidata = openDataProvider({
  id: 'wikidata',
  name: 'Wikidata',
  description:
    'Wikidata SPARQL — structured facts about almost any notable entity on Earth (events, people, places, organisations, works, infrastructure), most with coordinates, dates, counts and an image. THE general-purpose source when no topic-specific venue covers a request, and the right way to answer "map every X" for any X. Keyless via ctx.data.http() against https://query.wikidata.org/sparql?query=<urlencoded SPARQL>&format=json — pass timeoutMs: 30000 for a broad query, and prefer POST (method: \'POST\', body: <the SPARQL>, headers: { \'content-type\': \'application/sparql-query\' }) when the query is long. Results come back as { results: { bindings: [ { var: { value } } ] } }; coordinates arrive as "Point(lng lat)" WKT — note lng first. Read the wikidata/WIKIDATA.md reference doc for the query cookbook before writing one.'
})
