# Pipedrive

Pipedrive deals, people and organizations. Official API of pipedrive.com.

**Keyed, read-only.** The user connects their own Pipedrive credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pipedrive', path, params })` — `path` is the REST path on `https://api.pipedrive.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search deals, people, organizations and products.

```
GET /v1/itemSearch?term={query}&limit=20
```

- `query` (required) — Search text. e.g. `acme`

```js
const data = await ctx.data.venueGet({ provider: 'pipedrive', path: '/v1/itemSearch', params: { term: 'acme', limit: '20' } })
```

### `deals` — Open deals.

```
GET /v1/deals?status=open&limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'pipedrive', path: '/v1/deals', params: { status: 'open', limit: '25' } })
```

### `activities` — Your pending activities.

```
GET /v1/activities?done=0&limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'pipedrive', path: '/v1/activities', params: { done: '0', limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://pipedrive.readme.io/docs/how-to-find-the-api-token
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
