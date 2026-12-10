# Harvest

Harvest time, projects and invoices. Official API of getharvest.com.

**Keyed, read-only.** The user connects their own Harvest credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'harvest', path, params })` — `path` is the REST path on `https://api.harvestapp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's account id by the server — keep it literal.

## Endpoints

### `time` — Latest time entries.

```
GET /v2/time_entries?per_page=50
```

```js
const data = await ctx.data.venueGet({ provider: 'harvest', path: '/v2/time_entries', params: { per_page: '50' } })
```

### `projects` — Active projects.

```
GET /v2/projects?is_active=true
```

```js
const data = await ctx.data.venueGet({ provider: 'harvest', path: '/v2/projects', params: { is_active: 'true' } })
```

### `invoices` — Latest invoices.

```
GET /v2/invoices?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'harvest', path: '/v2/invoices', params: { per_page: '25' } })
```

## Notes

- Credentials: Account ID + API key. Get them at https://id.getharvest.com/developers
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
