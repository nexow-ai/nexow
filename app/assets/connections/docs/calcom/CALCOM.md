# Cal.com

Upcoming Cal.com bookings. Official API of cal.com.

**Keyed, read-only.** The user connects their own Cal.com credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'calcom', path, params })` — `path` is the REST path on `https://api.cal.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `bookings` — Upcoming bookings.

```
GET /v2/bookings?status=upcoming&take=25
```

```js
const data = await ctx.data.venueGet({ provider: 'calcom', path: '/v2/bookings', params: { status: 'upcoming', take: '25' } })
```

## Notes

- Credentials: API key. Get them at https://app.cal.com/settings/developer/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
