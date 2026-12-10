# Tomorrow.io

High-precision weather forecast. Official API of tomorrow.io.

**Keyed, read-only.** The user connects their own Tomorrow.io credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tomorrow_io', path, params })` — `path` is the REST path on `https://api.tomorrow.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v4/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `forecast` — Forecast for a place.

```
GET /v4/weather/forecast?location={place}&timesteps=1d
```

- `place` (required) — City or lat,lon. e.g. `madrid`

```js
const data = await ctx.data.venueGet({ provider: 'tomorrow_io', path: '/v4/weather/forecast', params: { location: 'madrid', timesteps: '1d' } })
```

## Notes

- Credentials: API key. Get them at https://app.tomorrow.io/development/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
