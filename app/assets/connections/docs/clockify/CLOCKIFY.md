# Clockify

Clockify workspaces and time. Official API of clockify.me.

**Keyed, read-only.** The user connects their own Clockify credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'clockify', path, params })` — `path` is the REST path on `https://api.clockify.me`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `user` — Your user and active workspace.

```
GET /api/v1/user
```

```js
const data = await ctx.data.venueGet({ provider: 'clockify', path: '/api/v1/user' })
```

### `workspaces` — Workspaces.

```
GET /api/v1/workspaces
```

```js
const data = await ctx.data.venueGet({ provider: 'clockify', path: '/api/v1/workspaces' })
```

## Notes

- Credentials: API key. Get them at https://app.clockify.me/user/preferences#advanced
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
