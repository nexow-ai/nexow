# BALLDONTLIE

NBA games, players and stats. Official API of balldontlie.io.

**Keyed, read-only.** The user connects their own BALLDONTLIE credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'balldontlie', path, params })` — `path` is the REST path on `https://api.balldontlie.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `players` — Search players.

```
GET /v1/players?search={query}
```

- `query` (required) — Search text. e.g. `doncic`

```js
const data = await ctx.data.venueGet({ provider: 'balldontlie', path: '/v1/players', params: { search: 'doncic' } })
```

## Notes

- Credentials: API key. Get them at https://app.balldontlie.io/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
