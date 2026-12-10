# Postman

Your Postman collections and workspaces. Official API of postman.com.

**Keyed, read-only.** The user connects their own Postman credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'postman', path, params })` — `path` is the REST path on `https://api.getpostman.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/collections`…, GET `/workspaces`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `collections` — Collections.

```
GET /collections
```

```js
const data = await ctx.data.venueGet({ provider: 'postman', path: '/collections' })
```

### `workspaces` — Workspaces.

```
GET /workspaces
```

```js
const data = await ctx.data.venueGet({ provider: 'postman', path: '/workspaces' })
```

## Notes

- Credentials: API key. Get them at https://web.postman.co/settings/me/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
