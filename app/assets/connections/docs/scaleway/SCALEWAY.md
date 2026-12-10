# Scaleway

Scaleway servers per zone. Official API of scaleway.com.

**Keyed, read-only.** The user connects their own Scaleway credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'scaleway', path, params })` — `path` is the REST path on `https://api.scaleway.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/instance/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `servers` — Servers in a zone.

```
GET /instance/v1/zones/{zone}/servers
```

- `zone` (default `fr-par-1`) — Zone. e.g. `fr-par-1`

```js
const data = await ctx.data.venueGet({ provider: 'scaleway', path: '/instance/v1/zones/fr-par-1/servers' })
```

## Notes

- Credentials: API key. Get them at https://console.scaleway.com/iam/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
