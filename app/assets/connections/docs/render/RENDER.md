# Render

Services deployed on Render. Official API of render.com.

**Keyed, read-only.** The user connects their own Render credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'render', path, params })` — `path` is the REST path on `https://api.render.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `services` — Services with their status.

```
GET /v1/services?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'render', path: '/v1/services', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://dashboard.render.com/u/settings#api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
