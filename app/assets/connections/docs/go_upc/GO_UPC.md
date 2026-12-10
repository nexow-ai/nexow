# Go-UPC

Product data from a barcode. Official API of go-upc.com.

**Keyed, read-only.** The user connects their own Go-UPC credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'go_upc', path, params })` — `path` is the REST path on `https://go-upc.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `barcode` — Product by barcode.

```
GET /api/v1/code/{code}
```

- `code` (required) — Barcode. e.g. `0012000161155`

```js
const data = await ctx.data.venueGet({ provider: 'go_upc', path: '/api/v1/code/0012000161155' })
```

## Notes

- Credentials: API key. Get them at https://go-upc.com/plans/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
