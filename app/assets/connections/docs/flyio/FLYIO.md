# Fly.io

The apps of your Fly.io organization. Official API of fly.io.

**Keyed, read-only.** The user connects their own Fly.io credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'flyio', path, params })` — `path` is the REST path on `https://api.machines.dev`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `apps` — Apps of an organization.

```
GET /v1/apps?org_slug={org}
```

- `org` (default `personal`) — Organization slug. e.g. `personal`

```js
const data = await ctx.data.venueGet({ provider: 'flyio', path: '/v1/apps', params: { org_slug: 'personal' } })
```

## Notes

- Credentials: API key. Get them at https://fly.io/user/personal_access_tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
