# Swiss public transport

Train and bus connections in Switzerland. Official API of transport.opendata.ch.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `connections` — Next connections between two Swiss stations.

```
GET https://transport.opendata.ch/v1/connections?from={from}&to={to}&limit=4
```

- `from` (required) — From station. e.g. `Zürich`
- `to` (required) — To station. e.g. `Bern`

```js
const res = await ctx.data.http({ url: `https://transport.opendata.ch/v1/connections?from=${encodeURIComponent('Zürich')}&to=${encodeURIComponent('Bern')}&limit=4`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "connections": [
  {
   "from": {
    "station": "…",
    "arrival": "…",
    "arrivalTimestamp": "…",
    "departure": "…",
    "departureTimestamp": "…",
    "delay": "…",
    "platform": "…",
    "prognosis": "…",
    "realtimeAvailability": "…",
    "location": "…"
   },
   "to": {
    "station": "…",
    "arrival": "…",
    "arrivalTimestamp": "…",
    "departure": "…",
    "departureTimestamp": "…",
    "delay": "…",
    "platform": "…",
    "prognosis": "…",
    "realtimeAvailability": "…",
    "location": "…"
   },
   "duration": "00d01:16:00",
   "transfers": 1,
   "service": null,
   "products": [
    "…"
   ],
   "capacity1st": 1,
   "capacity2nd": 2,
   "sections": [
    "…"
   ]
  }
 ],
 "from": {
  "id": "8503000",
  "name": "Zürich HB",
  "score": null,
  "coordinate": {
   "type": "WGS84",
   "x": 47.378176,
   "y": 8.540212
  },
  "distance": null
 },
 "to": {
  "id":
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
