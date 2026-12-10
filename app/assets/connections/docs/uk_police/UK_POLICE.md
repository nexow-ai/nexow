# UK Police

Recorded crime near a point in the UK. Official API of police.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `crimes` — Street-level crimes near a UK point in the latest month.

```
GET https://data.police.uk/api/crimes-street/all-crime?lat={lat}&lng={lon}
```

- `lat` (required) — Latitude. e.g. `51.5074`
- `lon` (required) — Longitude. e.g. `-0.1278`

```js
const res = await ctx.data.http({ url: `https://data.police.uk/api/crimes-street/all-crime?lat=${encodeURIComponent('51.5074')}&lng=${encodeURIComponent('-0.1278')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "category": "anti-social-behaviour",
  "location_type": "Force",
  "location": {
   "latitude": "51.517114",
   "street": {
    "id": "…",
    "name": "…"
   },
   "longitude": "-0.119009"
  },
  "context": "",
  "outcome_status": null,
  "persistent_id": "",
  "id": 138387184,
  "location_subtype": "",
  "month": "2026-10"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
