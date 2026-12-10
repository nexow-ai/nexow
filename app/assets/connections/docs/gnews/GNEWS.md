# GNews

News from 60,000 sources in many languages. Official API of gnews.io.

**Keyed, read-only.** The user connects their own GNews credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'gnews', path, params })` — `path` is the REST path on `https://gnews.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search news.

```
GET /api/v4/search?q={query}&lang={lang}&max=10
```

- `query` (required) — Search text. e.g. `energía solar`
- `lang` (default `es`) — Language. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'gnews', path: '/api/v4/search', params: { q: 'energía solar', lang: 'es', max: '10' } })
```

## Notes

- Credentials: API key. Get them at https://gnews.io/dashboard
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
