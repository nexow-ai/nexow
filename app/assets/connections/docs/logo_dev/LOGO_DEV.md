# Logo.dev

Search brands and their official logo. Official API of logo.dev.

**Keyed, read-only.** The user connects their own Logo.dev credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'logo_dev', path, params })` — `path` is the REST path on `https://api.logo.dev`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Brands matching a name (domain and logo).

```
GET /search?q={query}
```

- `query` (required) — Search text. e.g. `Mercadona`

```js
const data = await ctx.data.venueGet({ provider: 'logo_dev', path: '/search', params: { q: 'Mercadona' } })
```

## Notes

- Credentials: API key. Get them at https://www.logo.dev/dashboard
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
