# Lever

Lever opportunities (candidates) and postings. Official API of lever.co.

**Keyed, read-only.** The user connects their own Lever credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'lever', path, params })` — `path` is the REST path on `https://api.lever.co`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `opportunities` — Latest candidates.

```
GET /v1/opportunities?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'lever', path: '/v1/opportunities', params: { limit: '25' } })
```

### `postings` — Job postings.

```
GET /v1/postings?state=published
```

```js
const data = await ctx.data.venueGet({ provider: 'lever', path: '/v1/postings', params: { state: 'published' } })
```

## Notes

- Credentials: API key. Get them at https://help.lever.co/hc/en-us/articles/360042364412
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
