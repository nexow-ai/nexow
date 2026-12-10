# Tailscale

Devices on your Tailscale network and whether they are online. Official API of tailscale.com.

**Keyed, read-only.** The user connects their own Tailscale credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tailscale', path, params })` — `path` is the REST path on `https://api.tailscale.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `devices` — Devices.

```
GET /api/v2/tailnet/-/devices
```

```js
const data = await ctx.data.venueGet({ provider: 'tailscale', path: '/api/v2/tailnet/-/devices' })
```

## Notes

- Credentials: API key. Get them at https://login.tailscale.com/admin/settings/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
