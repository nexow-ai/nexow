# Data.gov

**Keyed** (free) access to the shared **api.data.gov gateway** — ONE key authenticates dozens
of unrelated federal APIs behind it (College Scorecard, NREL, FEC, Regulations.gov, and more).
This is a gateway, not a single dataset API. No candle data of its own — a widget reads it with
`ctx.data.venueGet({ provider: 'data_gov', path, params })` only.

NASA's `api.nasa.gov` accepts the same key family but is a **different host** — it is not
reachable through this proxy. Use the separate NASA connector for that.

## Auth

Free key from https://api.data.gov/signup/, or the literal `DEMO_KEY` (works with no signup,
same convention as NASA — heavily rate-limited). Data.gov has its **own** server proxy
(`server/api/connections/data-gov.post.ts`) that attaches the connected key server-side as the
`api_key` query param — a widget never puts the key in `params` itself.

## What it actually gets you

There is no single "Data.gov API response shape" — the key just unlocks whichever
api.data.gov-fronted API the widget targets, and that API's own docs are the source of truth
for its endpoints and fields. Any `/…` path on `api.data.gov` is reachable (the proxy has no
fixed prefix — it's a gateway to many APIs, not one). One well-known example, used to validate
the key at connect time:

```
path: /ed/collegescorecard/v1/schools   params: { per_page: 1, fields: 'id,school.name' }
```

```json
{ "metadata": { "total": 6484, "page": 0, "per_page": 1 },
  "results": [ { "id": 100654, "school.name": "Alabama A & M University" } ] }
```

Other member APIs on `api.data.gov` (NREL utility rates, FEC campaign finance, Regulations.gov
dockets, USDA FoodData Central) each have their own path and JSON shape — read that specific
API's docs before calling it, and probe it before shipping code you haven't verified. (NASA is
the one exception — see the note above, use the NASA connector instead.)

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
