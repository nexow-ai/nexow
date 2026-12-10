# aviationstack

Flight status: delays, gate and times. Official API of aviationstack.com.

**Keyed, read-only.** The user connects their own aviationstack credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'aviationstack', path, params })` — `path` is the REST path on `https://api.aviationstack.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `flight` — Status of a flight by IATA number (e.g. IB3166).

```
GET /v1/flights?flight_iata={flight}
```

- `flight` (required) — Flight number. e.g. `IB3166`

```js
const data = await ctx.data.venueGet({ provider: 'aviationstack', path: '/v1/flights', params: { flight_iata: 'IB3166' } })
```

## Notes

- Credentials: API key. Get them at https://aviationstack.com/signup/free
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
