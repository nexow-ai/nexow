# Fathom Analytics

Fathom Analytics sites and visits. Official API of usefathom.com.

**Keyed, read-only.** The user connects their own Fathom Analytics credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'fathom', path, params })` — `path` is the REST path on `https://api.usefathom.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `sites` — Sites.

```
GET /v1/sites
```

```js
const data = await ctx.data.venueGet({ provider: 'fathom', path: '/v1/sites' })
```

## Notes

- Credentials: API key. Get them at https://app.usefathom.com/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
