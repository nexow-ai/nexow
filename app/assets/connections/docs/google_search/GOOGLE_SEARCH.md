# Google Programmable Search

Google search with your own programmable search engine. Official API of programmablesearchengine.google.com.

**Keyed, read-only.** The user connects their own Google Programmable Search credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'google_search', path, params })` — `path` is the REST path on `https://www.googleapis.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/customsearch/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's search engine id (cx) by the server — keep it literal.

## Endpoints

### `search` — Web results.

```
GET /customsearch/v1?cx={account}&q={query}&num=10
```

- `query` (required) — Search text. e.g. `normativa etiquetado alimentos`

```js
const data = await ctx.data.venueGet({ provider: 'google_search', path: '/customsearch/v1', params: { q: 'normativa etiquetado alimentos', num: '10' } })
```

## Notes

- Credentials: Search engine ID (cx) + API key. Get them at https://developers.google.com/custom-search/v1/introduction
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
