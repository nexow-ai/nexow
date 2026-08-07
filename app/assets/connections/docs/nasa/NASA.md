# NASA Open APIs

**Keyed** (free, or the shared `DEMO_KEY`) access to NASA's public data APIs — Astronomy
Picture of the Day, Near Earth Object tracking, Earth imagery, and more. No candle data of
its own — a widget reads it with `ctx.data.venueGet({ provider: 'nasa', path, params })` only.

## Auth

Free key from https://api.nasa.gov/, or the literal string `DEMO_KEY` — connect with that and
NASA has its **own** server proxy (`server/api/connections/nasa.post.ts`) that attaches
whichever key is on the connection server-side as the `api_key` query param; a widget never
puts the key in `params` itself. `DEMO_KEY` still works through the same proxy (heavily
rate-limited — see Limits); it's a universal public literal, not a per-user secret, but the
user still connects it like any other key so `ctx.data.venueGet()` has a credential to send.

## Endpoints

Call with `ctx.data.venueGet({ provider: 'nasa', path: '/planetary/...'|'/neo/...', params: {...} })`
— `path` must start with `/planetary/` or `/neo/` (the proxy's allow-list):

```
path: /planetary/apod         params: { date?: 'YYYY-MM-DD' }
      (Astronomy Picture of the Day)

path: /neo/rest/v1/feed       params: { start_date: 'YYYY-MM-DD', end_date: 'YYYY-MM-DD' }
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
