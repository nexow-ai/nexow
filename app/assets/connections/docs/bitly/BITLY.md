# Bitly

Your Bitly account and default group. Official API of bitly.com.

**Keyed, read-only.** The user connects their own Bitly credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'bitly', path, params })` — `path` is the REST path on `https://api-ssl.bitly.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v4/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `user` — Your account and default group.

```
GET /v4/user
```

```js
const data = await ctx.data.venueGet({ provider: 'bitly', path: '/v4/user' })
```

## Notes

- Credentials: API key. Get them at https://app.bitly.com/settings/api/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
