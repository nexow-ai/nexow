# Mercado Libre

Search products and check your listings on Mercado Libre. Official API of mercadolibre.com.

**Keyed, read-only.** The user connects their own Mercado Libre credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mercadolibre', path, params })` — `path` is the REST path on `https://api.mercadolibre.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/sites/`…, GET `/users/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search listings in one country site (price, seller, condition).

```
GET /sites/{site}/search?q={query}&limit=20
```

- `query` (required) — Search text. e.g. `iphone`
- `site` (default `MLA`) — Country site: MLA Argentina, MLM México, MLB Brasil, MCO Colombia…. e.g. `MLA`

```js
const data = await ctx.data.venueGet({ provider: 'mercadolibre', path: '/sites/MLA/search', params: { q: 'iphone', limit: '20' } })
```

### `me` — Your account.

```
GET /users/me
```

```js
const data = await ctx.data.venueGet({ provider: 'mercadolibre', path: '/users/me' })
```

## Notes

- Credentials: API key. Get them at https://developers.mercadolibre.com/en_us/authentication-and-authorization
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
