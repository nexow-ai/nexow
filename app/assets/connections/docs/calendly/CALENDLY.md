# Calendly

Your scheduled Calendly meetings. Official API of calendly.com.

**Keyed, read-only.** The user connects their own Calendly credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'calendly', path, params })` — `path` is the REST path on `https://api.calendly.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/scheduled_events`…, GET `/users/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `me` — Your user (its uri is needed for events).

```
GET /users/me
```

```js
const data = await ctx.data.venueGet({ provider: 'calendly', path: '/users/me' })
```

### `events` — Upcoming meetings.

```
GET /scheduled_events?user={user_uri}&status=active&sort=start_time:asc&count=25
```

- `user_uri` (required) — User uri (from me). e.g. `https://api.calendly.com/users/AAAA`

```js
const data = await ctx.data.venueGet({ provider: 'calendly', path: '/scheduled_events', params: { user: 'https://api.calendly.com/users/AAAA', status: 'active', sort: 'start_time:asc', count: '25' } })
```

## Notes

- Credentials: API key. Get them at https://calendly.com/integrations/api_webhooks
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
