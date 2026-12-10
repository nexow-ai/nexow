# Better Stack

Better Stack uptime monitors and incidents. Official API of betterstack.com.

**Keyed, read-only.** The user connects their own Better Stack credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'betterstack', path, params })` — `path` is the REST path on `https://uptime.betterstack.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `monitors` — Monitors and their status.

```
GET /api/v2/monitors
```

```js
const data = await ctx.data.venueGet({ provider: 'betterstack', path: '/api/v2/monitors' })
```

### `incidents` — Incidents.

```
GET /api/v3/incidents
```

```js
const data = await ctx.data.venueGet({ provider: 'betterstack', path: '/api/v3/incidents' })
```

## Notes

- Credentials: API key. Get them at https://betterstack.com/docs/uptime/api/getting-started-with-uptime-api/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
