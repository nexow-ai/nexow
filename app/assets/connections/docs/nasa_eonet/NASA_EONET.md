# NASA EONET

Active wildfires, volcanoes, storms and floods. Official API of eonet.gsfc.nasa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `events` — Open natural events (category, title, coordinates).

```
GET https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=20
```

```js
const res = await ctx.data.http({ url: `https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=20`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "title": "EONET Events",
 "description": "Natural events from EONET.",
 "link": "https://eonet.gsfc.nasa.gov/api/v3/events",
 "events": [
  {
   "id": "EONET_26968",
   "title": "Tropical Cyclone Kaani",
   "description": null,
   "link": "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_26968",
   "closed": null,
   "categories": [
    "…"
   ],
   "sources": [
    "…"
   ],
   "geometry": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
