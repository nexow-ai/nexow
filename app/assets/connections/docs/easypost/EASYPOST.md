# EasyPost

Multi-carrier shipments and tracking with EasyPost. Official API of easypost.com.

**Keyed, read-only.** The user connects their own EasyPost credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'easypost', path, params })` — `path` is the REST path on `https://api.easypost.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `shipments` — Latest shipments.

```
GET /v2/shipments?page_size=25
```

```js
const data = await ctx.data.venueGet({ provider: 'easypost', path: '/v2/shipments', params: { page_size: '25' } })
```

### `trackers` — Latest trackers.

```
GET /v2/trackers?page_size=25
```

```js
const data = await ctx.data.venueGet({ provider: 'easypost', path: '/v2/trackers', params: { page_size: '25' } })
```

## Notes

- Credentials: API key. Get them at https://www.easypost.com/account/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
