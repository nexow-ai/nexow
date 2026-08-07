# OpenSky Network

**Keyless** live flight tracking — current ADS-B state vectors (position, altitude, speed,
heading) for aircraft in the air right now. An **OPEN-DATA** venue: a widget reads it with
`ctx.data.http({ url })` only. Pairs naturally with a Leaflet map via `ctx.map`.

## Endpoint

```
GET https://opensky-network.org/api/states/all?lamin=<minLat>&lomin=<minLon>&lamax=<maxLat>&lomax=<maxLon>
    e.g. Switzerland: ?lamin=45.8&lomin=5.9&lamax=47.8&lomax=10.5
```

**Always pass a bounding box.** The whole-earth response is several MB (it will hit the
proxy's size cap) and burns the daily quota for nothing.

## Response shape — an array of FIXED-INDEX arrays, not objects

```json
{ "time": 1754500000,
  "states": [
    ["4b1817", "SWR123  ", "Switzerland", 1754499998, 1754499999,
     8.55, 47.45, 11582.4, false, 245.2, 271.5, 0.0,
     null, 11887.2, "1000", false, 0]
  ] }
```

| idx | field | notes |
| --- | --- | --- |
| 0 | icao24 | unique aircraft id |
| 1 | callsign | **8 chars, space-padded — `.trim()` it**; can be null |
| 2 | origin_country | |
| 3 / 4 | time_position / last_contact | unix **seconds** |
| 5 / 6 | **longitude / latitude** | **LON at 5, LAT at 6** — Leaflet wants `[s[6], s[5]]` |
| 7 | baro_altitude | **meters**; null on ground |
| 8 | on_ground | boolean |
| 9 | velocity | **m/s** (×3.6 = km/h, ×1.944 = knots) |
| 10 | true_track | degrees clockwise from north (rotate a plane icon by it) |
| 11 | vertical_rate | m/s, negative = descending |
| 13 | geo_altitude | meters |
| 14 | squawk | |

## Gotchas

- **`states` is `null`** (not `[]`) when the box holds no aircraft — `data.states ?? []`.
- Any individual field can be null (fresh contacts miss position; grounded planes miss
  altitude) — filter out rows with null lat/lon before mapping.
- Anonymous access serves ~10-second-old data and a strict daily budget (~400 requests/day
  per IP): poll **no faster than every 30–60 s**, always with `cacheSeconds: 30` or more so
  many widgets share one request (300 s is the proxy's maximum). A 429 means slow down,
  not retry.
- **A 429 body is plain text, not JSON** (`Too many requests`), so `data` is `null` while
  `status` is 429 and `text` carries the message — branch on `status` before touching
  `data`, or the widget dies on `data.states` instead of showing "rate-limited, retrying".
  The budget is shared across everyone on this deployment's egress IP, so a 429 can happen
  on your first call of the day.
