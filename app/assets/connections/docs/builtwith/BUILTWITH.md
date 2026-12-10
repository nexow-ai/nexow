# BuiltWith

What technologies a website is built with (store, analytics, payments…). Official API of builtwith.com.

**Keyed, read-only.** The user connects their own BuiltWith credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'builtwith', path, params })` — `path` is the REST path on `https://api.builtwith.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/free1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `lookup` — Technology groups of a domain.

```
GET /free1/api.json?LOOKUP={domain}
```

- `domain` (required) — Domain. e.g. `mango.com`

```js
const data = await ctx.data.venueGet({ provider: 'builtwith', path: '/free1/api.json', params: { LOOKUP: 'mango.com' } })
```

## Notes

- Credentials: API key. Get them at https://api.builtwith.com/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
