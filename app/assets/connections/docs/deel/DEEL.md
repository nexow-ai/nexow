# Deel

Deel contracts and people. Official API of deel.com.

**Keyed, read-only.** The user connects their own Deel credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'deel', path, params })` — `path` is the REST path on `https://api.letsdeel.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/rest/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `contracts` — Contracts.

```
GET /rest/v2/contracts?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'deel', path: '/rest/v2/contracts', params: { limit: '25' } })
```

### `people` — People.

```
GET /rest/v2/people?limit=50
```

```js
const data = await ctx.data.venueGet({ provider: 'deel', path: '/rest/v2/people', params: { limit: '50' } })
```

## Notes

- Credentials: API key. Get them at https://developer.deel.com/docs/api-tokens-1
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
