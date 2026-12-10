# Brandfetch

Official logos, colors, fonts and social links of any brand. Official API of brandfetch.com.

**Keyed, read-only.** The user connects their own Brandfetch credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'brandfetch', path, params })` — `path` is the REST path on `https://api.brandfetch.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `brand` — Brand kit of a domain.

```
GET /v2/brands/{domain}
```

- `domain` (required) — Brand domain. e.g. `nike.com`

```js
const data = await ctx.data.venueGet({ provider: 'brandfetch', path: '/v2/brands/nike.com' })
```

## Notes

- Credentials: API key. Get them at https://developers.brandfetch.com/dashboard/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
