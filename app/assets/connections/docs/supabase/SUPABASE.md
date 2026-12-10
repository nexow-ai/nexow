# Supabase

Your Supabase projects and their status. Official API of supabase.com.

**Keyed, read-only.** The user connects their own Supabase credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'supabase', path, params })` — `path` is the REST path on `https://api.supabase.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `projects` — Projects.

```
GET /v1/projects
```

```js
const data = await ctx.data.venueGet({ provider: 'supabase', path: '/v1/projects' })
```

## Notes

- Credentials: API key. Get them at https://supabase.com/dashboard/account/tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
