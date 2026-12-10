# Pushbullet

Your latest Pushbullet pushes. Official API of pushbullet.com.

**Keyed, read-only.** The user connects their own Pushbullet credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pushbullet', path, params })` — `path` is the REST path on `https://api.pushbullet.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `pushes` — Latest pushes.

```
GET /v2/pushes?limit=20
```

```js
const data = await ctx.data.venueGet({ provider: 'pushbullet', path: '/v2/pushes', params: { limit: '20' } })
```

## Notes

- Credentials: API key. Get them at https://www.pushbullet.com/#settings/account
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
