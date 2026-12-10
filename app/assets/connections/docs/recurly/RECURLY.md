# Recurly

Recurly subscriptions and accounts. Official API of recurly.com.

**Keyed, read-only.** The user connects their own Recurly credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'recurly', path, params })` — `path` is the REST path on `https://v3.recurly.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/accounts`…, GET `/subscriptions`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `subscriptions` — Subscriptions.

```
GET /subscriptions?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'recurly', path: '/subscriptions', params: { limit: '25' } })
```

### `accounts` — Customer accounts.

```
GET /accounts?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'recurly', path: '/accounts', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://docs.recurly.com/docs/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
