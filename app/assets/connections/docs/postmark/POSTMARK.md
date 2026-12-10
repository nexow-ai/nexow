# Postmark

Postmark sent messages and stats. Official API of postmarkapp.com.

**Keyed, read-only.** The user connects their own Postmark credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'postmark', path, params })` — `path` is the REST path on `https://api.postmarkapp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/messages/`…, GET `/stats/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `messages` — Latest outbound messages.

```
GET /messages/outbound?count=25&offset=0
```

```js
const data = await ctx.data.venueGet({ provider: 'postmark', path: '/messages/outbound', params: { count: '25', offset: '0' } })
```

### `stats` — Outbound stats.

```
GET /stats/outbound
```

```js
const data = await ctx.data.venueGet({ provider: 'postmark', path: '/stats/outbound' })
```

## Notes

- Credentials: API key. Get them at https://account.postmarkapp.com/servers
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
