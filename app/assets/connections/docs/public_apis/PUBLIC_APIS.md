# Public APIs — keyless directory

The community [public-apis](https://github.com/nexow-ai/public-apis) list filtered to the 691 APIs that need **no authentication** and speak **https** — the only kind a widget can call. Every one of them is reachable right now via `ctx.data.http()`; none needs a Connection credential.

## How to call one

- `ctx.data.http({ url, as: 'json', cacheSeconds })` — GET, https-only, keyless, size/time-capped, briefly cached. A non-2xx status is RETURNED (`status`), not thrown — render a real message for it.
- The links in the category tables are documentation/homepage pages, NOT endpoint URLs. Derive the real endpoint from what you know of the API; when unsure, say so in the widget instead of guessing wildly.
- Ignore the CORS column for fetching — requests go through the server proxy, so CORS never blocks a widget. It only matters for future browser-direct modes.
- This is a community-curated list: an entry can be stale, moved, or rate-limited. Handle failures gracefully and prefer a connected venue when one covers the same data.

## Start with the verified shortlist

`public_apis/POPULAR_ENDPOINTS.md` (in the doc index) carries the most-requested keyless APIs
with their REAL endpoints and response shapes — crypto prices, countries, ISS position, TV/books/art,
GitHub repos, test data — plus the dedicated-venue topics to prefer. Check it before deriving an
endpoint from a docs link, and verify anything else with probe_url.

## Categories

Each category has a reference doc at `public_apis/categories/<slug>.md` (all listed in the doc index) with the per-API table: name, description, docs link, CORS.

animals (20) · anime (10) · anti-malware (1) · art-and-design (10) · blockchain (5) · books (19) · business (7) · calendar (8) · cloud-storage-and-file-sharing (4) · cryptocurrency (26) · currency-exchange (11) · data-validation (1) · development (61) · dictionaries (4) · documents-and-productivity (2) · email (8) · entertainment (14) · environment (8) · finance (12) · food-and-drink (10) · games-and-comics (59) · geocoding (41) · government (65) · health (26) · jobs (7) · machine-learning (5) · music (11) · news (5) · open-data (25) · open-source-projects (7) · patent (2) · personality (18) · phone (1) · photography (5) · programming (1) · science-and-math (29) · security (17) · social (9) · sports-and-fitness (18) · test-data (19) · text-analysis (1) · tracking (2) · transportation (27) · url-shorteners (10) · vehicle (4) · video (25) · weather (11)
