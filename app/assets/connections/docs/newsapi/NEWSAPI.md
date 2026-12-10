# NewsAPI

News from 150,000 outlets. Official API of newsapi.org.

**Keyed, read-only.** The user connects their own NewsAPI credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'newsapi', path, params })` — `path` is the REST path on `https://newsapi.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Articles matching the text, newest first.

```
GET /v2/everything?q={query}&language={lang}&sortBy=publishedAt&pageSize=10
```

- `query` (required) — Search text. e.g. `vivienda`
- `lang` (default `es`) — Language. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'newsapi', path: '/v2/everything', params: { q: 'vivienda', language: 'es', sortBy: 'publishedAt', pageSize: '10' } })
```

## Notes

- Credentials: API key. Get them at https://newsapi.org/register
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
