# WeatherAPI.com

Current weather, forecast and alerts. Official API of weatherapi.com.

**Keyed, read-only.** The user connects their own WeatherAPI.com credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'weatherapi', path, params })` — `path` is the REST path on `https://api.weatherapi.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `forecast` — 3-day forecast.

```
GET /v1/forecast.json?q={place}&days=3&lang=es&alerts=yes
```

- `place` (required) — City or lat,lon. e.g. `Bilbao`

```js
const data = await ctx.data.venueGet({ provider: 'weatherapi', path: '/v1/forecast.json', params: { q: 'Bilbao', days: '3', lang: 'es', alerts: 'yes' } })
```

## Notes

- Credentials: API key. Get them at https://www.weatherapi.com/my/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
