# Miro

Search your Miro boards by name. Official API of miro.com.

**Keyed, read-only.** The user connects their own Miro credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'miro', path, params })` — `path` is the REST path on `https://api.miro.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `boards` — Search boards.

```
GET /v2/boards?query={query}&limit=20
```

- `query` (default `''`) — Search text. e.g. `roadmap`

```js
const data = await ctx.data.venueGet({ provider: 'miro', path: '/v2/boards', params: { query: 'roadmap', limit: '20' } })
```

## Notes

- Credentials: API key. Get them at https://developers.miro.com/docs/rest-api-build-your-first-hello-world-app
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
