# Kit

Kit (formerly ConvertKit) subscribers and broadcasts. Official API of kit.com.

**Keyed, read-only.** The user connects their own Kit credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'kit', path, params })` — `path` is the REST path on `https://api.kit.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v4/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `subscribers` — Subscribers.

```
GET /v4/subscribers?per_page=50
```

```js
const data = await ctx.data.venueGet({ provider: 'kit', path: '/v4/subscribers', params: { per_page: '50' } })
```

### `broadcasts` — Broadcasts.

```
GET /v4/broadcasts?per_page=20
```

```js
const data = await ctx.data.venueGet({ provider: 'kit', path: '/v4/broadcasts', params: { per_page: '20' } })
```

## Notes

- Credentials: API key. Get them at https://app.kit.com/account_settings/developer_settings
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
