# beehiiv

beehiiv publications and newsletters. Official API of beehiiv.com.

**Keyed, read-only.** The user connects their own beehiiv credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'beehiiv', path, params })` — `path` is the REST path on `https://api.beehiiv.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `publications` — Your publications and their ids.

```
GET /v2/publications?expand[]=stats
```

```js
const data = await ctx.data.venueGet({ provider: 'beehiiv', path: '/v2/publications', params: { 'expand[]': 'stats' } })
```

### `posts` — Posts of a publication.

```
GET /v2/publications/{publication_id}/posts?limit=20
```

- `publication_id` (required) — Publication id. e.g. `pub_00000000-0000-0000-0000-000000000000`

```js
const data = await ctx.data.venueGet({ provider: 'beehiiv', path: '/v2/publications/pub_00000000-0000-0000-0000-000000000000/posts', params: { limit: '20' } })
```

## Notes

- Credentials: API key. Get them at https://app.beehiiv.com/settings/integrations/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
