# Umami Cloud

Umami Cloud websites and stats. Official API of umami.is.

**Keyed, read-only.** The user connects their own Umami Cloud credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'umami', path, params })` — `path` is the REST path on `https://api.umami.is`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `websites` — Websites.

```
GET /v1/websites
```

```js
const data = await ctx.data.venueGet({ provider: 'umami', path: '/v1/websites' })
```

## Notes

- Credentials: API key. Get them at https://cloud.umami.is/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
