# DigitalOcean

DigitalOcean droplets, apps and balance. Official API of digitalocean.com.

**Keyed, read-only.** The user connects their own DigitalOcean credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'digitalocean', path, params })` — `path` is the REST path on `https://api.digitalocean.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `droplets` — Droplets (servers).

```
GET /v2/droplets?per_page=50
```

```js
const data = await ctx.data.venueGet({ provider: 'digitalocean', path: '/v2/droplets', params: { per_page: '50' } })
```

### `apps` — App Platform apps.

```
GET /v2/apps
```

```js
const data = await ctx.data.venueGet({ provider: 'digitalocean', path: '/v2/apps' })
```

### `balance` — Balance and month-to-date usage.

```
GET /v2/customers/my/balance
```

```js
const data = await ctx.data.venueGet({ provider: 'digitalocean', path: '/v2/customers/my/balance' })
```

## Notes

- Credentials: API key. Get them at https://cloud.digitalocean.com/account/api/tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
