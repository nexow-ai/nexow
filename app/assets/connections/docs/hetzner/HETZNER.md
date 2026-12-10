# Hetzner Cloud

The list of your Hetzner Cloud servers. Official API of hetzner.com.

**Keyed, read-only.** The user connects their own Hetzner Cloud credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'hetzner', path, params })` — `path` is the REST path on `https://api.hetzner.cloud`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `servers` — Servers.

```
GET /v1/servers
```

```js
const data = await ctx.data.venueGet({ provider: 'hetzner', path: '/v1/servers' })
```

## Notes

- Credentials: API key. Get them at https://docs.hetzner.cloud/#getting-started
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
