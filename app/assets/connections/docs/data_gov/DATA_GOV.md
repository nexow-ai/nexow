# Data.gov

**Keyed** (free) access to the shared **api.data.gov gateway** — ONE key authenticates dozens
of unrelated federal APIs behind it (College Scorecard, NREL, FEC, Regulations.gov, NASA's
api.nasa.gov, and more). This is a gateway, not a single dataset API. An **OPEN-DATA** venue:
a widget reads it with `ctx.data.http({ url })` only.

## Auth

Free key from https://api.data.gov/signup/, or the literal `DEMO_KEY` (works with no signup,
same convention as NASA — heavily rate-limited). `ctx.data.http()` attaches no stored
credential automatically — put `api_key=<key>` directly in the URL query string.

## What it actually gets you

There is no single "Data.gov API response shape" — the key just unlocks whichever
api.data.gov-fronted API the widget targets, and that API's own docs are the source of truth
for its endpoints and fields. One well-known example, used to validate the key at connect
time:

```
GET https://api.data.gov/ed/collegescorecard/v1/schools?api_key=<key>&per_page=1&fields=id,school.name
```

```json
{ "metadata": { "total": 6484, "page": 0, "per_page": 1 },
  "results": [ { "id": 100654, "school.name": "Alabama A & M University" } ] }
```

Other member APIs (NREL utility rates, FEC campaign finance, Regulations.gov dockets, USDA
FoodData Central, NASA) each have their own path and JSON shape — read that specific API's
docs before calling it, and probe it before shipping code you haven't verified.

## Gotchas & limits

- **The CKAN catalog search API is gone.** `catalog.data.gov/api/3/action/*` (the old
  dataset-search JSON API) now answers 404 for every path — data.gov replatformed off CKAN
  and never replaced it with a JSON search API. `catalog.data.gov` still serves an HTML
  browse UI only; there is no programmatic dataset discovery today. Don't build a widget
  around "search Data.gov's catalog" — point it at a specific member API instead.
- `DEMO_KEY` limits vary per member API but are typically **~30-40 requests/hour, ~50/day per
  IP**; a registered key raises this per that API's own published limit (often 1,000/hour).
  A 429 means back off, not retry immediately.
- Because one key spans many APIs, a 403 `API_KEY_INVALID` means the key itself is bad; other
  4xx/5xx errors are that specific member API's own failure — read its body for the reason.
