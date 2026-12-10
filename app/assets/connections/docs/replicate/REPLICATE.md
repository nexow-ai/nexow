# Replicate

Thousands of open AI models (image, audio, video) on Replicate. Official API of replicate.com.

**Keyed, read-only.** The user connects their own Replicate credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'replicate', path, params })` — `path` is the REST path on `https://api.replicate.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search models.

```
GET /v1/search?query={query}&limit=10
```

- `query` (required) — Search text. e.g. `upscale image`

```js
const data = await ctx.data.venueGet({ provider: 'replicate', path: '/v1/search', params: { query: 'upscale image', limit: '10' } })
```

### `predictions` — Your latest runs.

```
GET /v1/predictions
```

```js
const data = await ctx.data.venueGet({ provider: 'replicate', path: '/v1/predictions' })
```

## Notes

- Credentials: API key. Get them at https://replicate.com/account/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
