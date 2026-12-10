# Barcode Lookup

Identify products by barcode (EAN, UPC, ISBN). Official API of barcodelookup.com.

**Keyed, read-only.** The user connects their own Barcode Lookup credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'barcodelookup', path, params })` — `path` is the REST path on `https://api.barcodelookup.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `barcode` — Product by barcode.

```
GET /v3/products?barcode={code}
```

- `code` (required) — Barcode. e.g. `8412345678905`

```js
const data = await ctx.data.venueGet({ provider: 'barcodelookup', path: '/v3/products', params: { barcode: '8412345678905' } })
```

### `search` — Search products.

```
GET /v3/products?search={query}
```

- `query` (required) — Search text. e.g. `nutella`

```js
const data = await ctx.data.venueGet({ provider: 'barcodelookup', path: '/v3/products', params: { search: 'nutella' } })
```

## Notes

- Credentials: API key. Get them at https://www.barcodelookup.com/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
