# Contentful

Search published Contentful content. Official API of contentful.com.

**Keyed, read-only.** The user connects their own Contentful credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'contentful', path, params })` — `path` is the REST path on `https://cdn.contentful.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/spaces/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's space id by the server — keep it literal.

## Endpoints

### `search` — Search entries.

```
GET /spaces/{account}/environments/master/entries?query={query}&limit=20
```

- `query` (default `''`) — Search text. e.g. `oferta`

```js
const data = await ctx.data.venueGet({ provider: 'contentful', path: '/spaces/{account}/environments/master/entries', params: { query: 'oferta', limit: '20' } })
```

## Notes

- Credentials: Space ID + API key. Get them at https://www.contentful.com/developers/docs/references/authentication/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
