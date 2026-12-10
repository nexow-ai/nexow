# Front

Conversations in your Front shared inbox. Official API of front.com.

**Keyed, read-only.** The user connects their own Front credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'front', path, params })` — `path` is the REST path on `https://api2.frontapp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/conversations`…, GET `/conversations/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `conversations` — Latest conversations.

```
GET /conversations?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'front', path: '/conversations', params: { limit: '25' } })
```

### `search` — Search conversations.

```
GET /conversations/search/{query}
```

- `query` (required) — Search text. e.g. `factura`

```js
const data = await ctx.data.venueGet({ provider: 'front', path: '/conversations/search/factura' })
```

## Notes

- Credentials: API key. Get them at https://help.front.com/en/articles/2141
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
