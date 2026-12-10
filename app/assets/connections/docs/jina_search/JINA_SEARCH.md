# Jina Search

Searches the web and returns each result’s content, ready to read. Official API of jina.ai.

**Keyed, read-only.** The user connects their own Jina Search credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'jina_search', path, params })` — `path` is the REST path on `https://s.jina.ai`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search and read the top results.

```
GET /?q={query}
```

- `query` (required) — Search text. e.g. `tendencias retail 2026`

```js
const data = await ctx.data.venueGet({ provider: 'jina_search', path: '/', params: { q: 'tendencias retail 2026' } })
```

## Notes

- Credentials: API key. Get them at https://jina.ai/api-dashboard/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
