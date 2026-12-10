# Pinterest

Your Pinterest boards and pins. Official API of pinterest.com.

**Keyed, read-only.** The user connects their own Pinterest credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pinterest', path, params })` — `path` is the REST path on `https://api.pinterest.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v5/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `boards` — Your boards.

```
GET /v5/boards?page_size=25
```

```js
const data = await ctx.data.venueGet({ provider: 'pinterest', path: '/v5/boards', params: { page_size: '25' } })
```

## Notes

- Credentials: API key. Get them at https://developers.pinterest.com/apps/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
