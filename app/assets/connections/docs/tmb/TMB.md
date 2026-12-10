# TMB Barcelona

Next buses at a Barcelona stop. Official API of tmb.cat.

**Keyed, read-only.** The user connects their own TMB Barcelona credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tmb', path, params })` — `path` is the REST path on `https://api.tmb.cat`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `stop` — Next buses at a stop.

```
GET /v1/itransit/bus/parades/{stop}
```

- `stop` (required) — Stop code. e.g. `108`

```js
const data = await ctx.data.venueGet({ provider: 'tmb', path: '/v1/itransit/bus/parades/108' })
```

## Notes

- Credentials: App ID + App key. Get them at https://developer.tmb.cat/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
