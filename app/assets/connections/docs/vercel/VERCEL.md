# Vercel

Vercel projects and deployments. Official API of vercel.com.

**Keyed, read-only.** The user connects their own Vercel credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'vercel', path, params })` — `path` is the REST path on `https://api.vercel.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v6/`…, GET `/v9/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `projects` — Projects.

```
GET /v9/projects?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'vercel', path: '/v9/projects', params: { limit: '25' } })
```

### `deployments` — Latest deployments with their state.

```
GET /v6/deployments?limit=15
```

```js
const data = await ctx.data.venueGet({ provider: 'vercel', path: '/v6/deployments', params: { limit: '15' } })
```

## Notes

- Credentials: API key. Get them at https://vercel.com/account/tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
