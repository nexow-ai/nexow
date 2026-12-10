# adsb.lol

Track a flight by callsign or a plane by registration. Official API of adsb.lol.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `callsign` — Live position of a flight by callsign (e.g. IBE3166).

```
GET https://api.adsb.lol/v2/callsign/{callsign}
```

- `callsign` (required) — Callsign. e.g. `RYR1`

```js
const res = await ctx.data.http({ url: `https://api.adsb.lol/v2/callsign/${encodeURIComponent('RYR1')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "ac": [],
 "msg": "No error",
 "now": 1796900850500,
 "total": 0,
 "ctime": 1796900850500,
 "ptime": 0
}
```

### `near` — Aircraft within a radius (nautical miles) of a point.

```
GET https://api.adsb.lol/v2/point/{lat}/{lon}/{radius}
```

- `lat` (required) — Latitude. e.g. `40.47`
- `lon` (required) — Longitude. e.g. `-3.56`
- `radius` (default `25`) — Radius in NM. e.g. `25`

```js
const res = await ctx.data.http({ url: `https://api.adsb.lol/v2/point/${encodeURIComponent('40.47')}/${encodeURIComponent('-3.56')}/${encodeURIComponent('25')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "ac": [
  {
   "hex": "29cbb8",
   "type": "mlat",
   "flight": "PUMA20@@",
   "alt_baro": 2600,
   "gs": 107,
   "track": 106,
   "baro_rate": 0,
   "squawk": "7274",
   "category": "A0",
   "lat": 40.397579,
   "lon": -3.8959,
   "nic": 0,
   "rc": 0,
   "seen_pos": 1.471
  }
 ],
 "msg": "No error",
 "now": 1796900850523,
 "total": 35,
 "ctime": 1796900850523,
 "ptime": 0
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
