# NASA Open APIs

**Keyed** (free, or the shared `DEMO_KEY`) access to NASA's public data APIs — Astronomy
Picture of the Day, Near Earth Object tracking, Earth imagery, and more. An **OPEN-DATA**
venue: a widget reads it with `ctx.data.http({ url })` only.

## Auth

Free key from https://api.nasa.gov/, or the literal string `DEMO_KEY` which works for
**anyone with no signup at all** (heavily rate-limited — see Limits). `ctx.data.http()`
attaches no stored credential automatically — put `api_key=<key or DEMO_KEY>` directly in the
URL query string. Because `DEMO_KEY` is a universal public literal (not a per-user secret), a
widget can hardcode `api_key=DEMO_KEY` and work immediately without the user connecting
anything; prefer that for light/occasional use and mention a real key would raise the ceiling.

## Endpoints

```
GET https://api.nasa.gov/planetary/apod?api_key=<key>[&date=YYYY-MM-DD]
      (Astronomy Picture of the Day)

GET https://api.nasa.gov/neo/rest/v1/feed?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&api_key=<key>
      (Near Earth Objects — date range capped at 7 days)
```

## Response shape

```json
// APOD:
{ "date": "2026-08-07", "title": "...", "explanation": "...",
  "url": "https://apod.nasa.gov/apod/image/...jpg", "hdurl": "...", "media_type": "image",
  "copyright": "Jane Doe" }

// NeoWs feed — near_earth_objects is an OBJECT keyed by date, not an array:
{ "element_count": 12,
  "near_earth_objects": {
    "2026-08-07": [
      { "id": "2465633", "name": "465633 (2009 JR5)",
        "estimated_diameter": { "kilometers": { "estimated_diameter_min": 0.3, "estimated_diameter_max": 0.7 } },
        "is_potentially_hazardous_asteroid": true,
        "close_approach_data": [
          { "close_approach_date": "2026-08-07",
            "relative_velocity": { "kilometers_per_hour": "27600.5" },
            "miss_distance": { "kilometers": "1650000.2" },
            "orbiting_body": "Earth" } ] } ] } }
```

- `hdurl`/`copyright` are **optional**, and `media_type` can be `"video"` (then `url` is an
  embed link, not an image) — guard both before rendering `<img>`.
- NeoWs numeric fields (`relative_velocity`, `miss_distance`) come back as **strings** — `Number()`
  them before charting.
- Iterate `Object.entries(near_earth_objects)` to flatten the by-date object into rows.

## Gotchas & limits

- `DEMO_KEY`: roughly **30 requests/hour, 50/day per IP**. A registered key: **1,000/hour**
  by default. Remaining quota rides on `X-RateLimit-Remaining` — not readable from
  `ctx.data.http()` (only body/status come back), so just handle a 429 gracefully.
- APOD has no images before **1995-06-16**; an out-of-range or future `date` answers 400.
