# SerpApi

Google, Google Shopping and Google News results. Official API of serpapi.com.

**Keyed, read-only.** The user connects their own SerpApi credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'serpapi', path, params })` — `path` is the REST path on `https://serpapi.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search.json`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `google` — Google results.

```
GET /search.json?engine=google&q={query}&hl=es&num=10
```

- `query` (required) — Search text. e.g. `mejor proveedor de embalaje`

```js
const data = await ctx.data.venueGet({ provider: 'serpapi', path: '/search.json', params: { engine: 'google', q: 'mejor proveedor de embalaje', hl: 'es', num: '10' } })
```

### `shopping` — Google Shopping prices.

```
GET /search.json?engine=google_shopping&q={query}&hl=es&gl=es
```

- `query` (required) — Search text. e.g. `silla ergonómica`

```js
const data = await ctx.data.venueGet({ provider: 'serpapi', path: '/search.json', params: { engine: 'google_shopping', q: 'silla ergonómica', hl: 'es', gl: 'es' } })
```

### `news` — Google News.

```
GET /search.json?engine=google_news&q={query}&hl=es&gl=es
```

- `query` (required) — Search text. e.g. `inflación`

```js
const data = await ctx.data.venueGet({ provider: 'serpapi', path: '/search.json', params: { engine: 'google_news', q: 'inflación', hl: 'es', gl: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://serpapi.com/manage-api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
