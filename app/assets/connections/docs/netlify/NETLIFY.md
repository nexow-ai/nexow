# Netlify

Netlify sites and deploys. Official API of netlify.com.

**Keyed, read-only.** The user connects their own Netlify credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'netlify', path, params })` — `path` is the REST path on `https://api.netlify.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `sites` — Sites.

```
GET /api/v1/sites?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'netlify', path: '/api/v1/sites', params: { per_page: '25' } })
```

### `deploys` — Latest deploys of a site.

```
GET /api/v1/sites/{site_id}/deploys?per_page=10
```

- `site_id` (required) — Site id or domain. e.g. `miweb.netlify.app`

```js
const data = await ctx.data.venueGet({ provider: 'netlify', path: '/api/v1/sites/miweb.netlify.app/deploys', params: { per_page: '10' } })
```

## Notes

- Credentials: API key. Get them at https://app.netlify.com/user/applications#personal-access-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
