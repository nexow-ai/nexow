# ipwho.is

Approximate location of an IP address. Official API of ipwho.is.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `lookup` — Geolocation of an IP address.

```
GET https://ipwho.is/{ip}
```

- `ip` (required) — IP address. e.g. `8.8.8.8`

```js
const res = await ctx.data.http({ url: `https://ipwho.is/${encodeURIComponent('8.8.8.8')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "ip": "8.8.8.8",
 "success": true,
 "type": "IPv4",
 "continent": "North America",
 "continent_code": "NA",
 "country": "United States",
 "country_code": "US",
 "region": "California",
 "region_code": "CA",
 "city": "San Jose",
 "latitude": 37.3393939,
 "longitude": -121.8949553,
 "is_eu": false,
 "postal": "95025"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
