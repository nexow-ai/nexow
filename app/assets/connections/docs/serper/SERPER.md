# Serper (Google)

Real-time Google web and news results via Serper. Official API of serper.dev.

**Keyed, read-only.** The user connects their own Serper (Google) credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'serper', path, params })` — `path` is the REST path on `https://google.serper.dev`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/news` (a read query; JSON body as `params.body = JSON.stringify({...})`), POST `/search` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Google web results, answer box and knowledge graph.

```
POST /search
```

- `query` (required) — Search text. e.g. `restaurantes en Bilbao`

```js
const data = await ctx.data.venueGet({ provider: 'serper', path: '/search', params: { body: JSON.stringify({"q":"restaurantes en Bilbao","gl":"es","hl":"es","num":10}) } })
```

### `news` — Google News results.

```
POST /news
```

- `query` (required) — Search text. e.g. `Real Madrid`

```js
const data = await ctx.data.venueGet({ provider: 'serper', path: '/news', params: { body: JSON.stringify({"q":"Real Madrid","gl":"es","hl":"es"}) } })
```

## Notes

- Credentials: API key. Get them at https://serper.dev/api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
