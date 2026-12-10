# Eventbrite

Your Eventbrite events and attendees. Official API of eventbrite.com.

**Keyed, read-only.** The user connects their own Eventbrite credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'eventbrite', path, params })` — `path` is the REST path on `https://www.eventbriteapi.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `organizations` — Your organizations and their ids.

```
GET /v3/users/me/organizations/
```

```js
const data = await ctx.data.venueGet({ provider: 'eventbrite', path: '/v3/users/me/organizations/' })
```

### `events` — Events of an organization.

```
GET /v3/organizations/{organization_id}/events/?order_by=start_desc
```

- `organization_id` (required) — Organization id. e.g. `123456789`

```js
const data = await ctx.data.venueGet({ provider: 'eventbrite', path: '/v3/organizations/123456789/events/', params: { order_by: 'start_desc' } })
```

## Notes

- Credentials: API key. Get them at https://www.eventbrite.com/platform/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
