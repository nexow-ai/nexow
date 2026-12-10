# AirLabs

Flight status, airports and airlines. Official API of airlabs.co.

**Keyed, read-only.** The user connects their own AirLabs credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'airlabs', path, params })` — `path` is the REST path on `https://airlabs.co`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `flight` — Live status of a flight.

```
GET /api/v9/flight?flight_iata={flight}
```

- `flight` (required) — Flight number. e.g. `IB3166`

```js
const data = await ctx.data.venueGet({ provider: 'airlabs', path: '/api/v9/flight', params: { flight_iata: 'IB3166' } })
```

## Notes

- Credentials: API key. Get them at https://airlabs.co/account
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
