# SumUp

Sales taken with your SumUp card reader. Official API of sumup.com.

**Keyed, read-only.** The user connects their own SumUp credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sumup', path, params })` — `path` is the REST path on `https://api.sumup.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v0.1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `transactions` — Latest transactions.

```
GET /v0.1/me/transactions/history?limit=25&order=descending
```

```js
const data = await ctx.data.venueGet({ provider: 'sumup', path: '/v0.1/me/transactions/history', params: { limit: '25', order: 'descending' } })
```

### `me` — Merchant profile.

```
GET /v0.1/me
```

```js
const data = await ctx.data.venueGet({ provider: 'sumup', path: '/v0.1/me' })
```

## Notes

- Credentials: API key. Get them at https://me.sumup.com/settings/developer
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
