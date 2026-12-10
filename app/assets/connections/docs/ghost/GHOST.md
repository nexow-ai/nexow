# Ghost

Posts of your Ghost(Pro) blog. Official API of ghost.org.

**Keyed, read-only.** The user connects their own Ghost credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'ghost', path, params })` — `path` is the REST path on `https://<account>.ghost.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/ghost/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.ghost.io) by the server — keep it literal.

## Endpoints

### `posts` — Latest posts.

```
GET /ghost/api/content/posts/?limit=15&fields=title,url,published_at
```

```js
const data = await ctx.data.venueGet({ provider: 'ghost', path: '/ghost/api/content/posts/', params: { limit: '15', fields: 'title,url,published_at' } })
```

## Notes

- Credentials: Site (xxx.ghost.io) + API key. Get them at https://ghost.org/docs/content-api/#key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
