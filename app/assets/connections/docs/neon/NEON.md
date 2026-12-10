# Neon

Your Neon Postgres projects. Official API of neon.tech.

**Keyed, read-only.** The user connects their own Neon credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'neon', path, params })` — `path` is the REST path on `https://console.neon.tech`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `projects` — Projects.

```
GET /api/v2/projects
```

```js
const data = await ctx.data.venueGet({ provider: 'neon', path: '/api/v2/projects' })
```

## Notes

- Credentials: API key. Get them at https://console.neon.tech/app/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
