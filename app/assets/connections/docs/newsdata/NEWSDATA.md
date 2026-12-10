# NewsData.io

Live news worldwide by topic and country. Official API of newsdata.io.

**Keyed, read-only.** The user connects their own NewsData.io credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'newsdata', path, params })` — `path` is the REST path on `https://newsdata.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `latest` — Latest news.

```
GET /api/1/latest?q={query}&language={lang}
```

- `query` (required) — Search text. e.g. `vivienda`
- `lang` (default `es`) — Language. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'newsdata', path: '/api/1/latest', params: { q: 'vivienda', language: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://newsdata.io/api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
