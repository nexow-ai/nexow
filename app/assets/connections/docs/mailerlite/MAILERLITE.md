# MailerLite

MailerLite subscribers and campaigns. Official API of mailerlite.com.

**Keyed, read-only.** The user connects their own MailerLite credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mailerlite', path, params })` — `path` is the REST path on `https://connect.mailerlite.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `subscribers` — Subscribers.

```
GET /api/subscribers?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'mailerlite', path: '/api/subscribers', params: { limit: '25' } })
```

### `campaigns` — Sent campaigns.

```
GET /api/campaigns?filter[status]=sent&limit=20
```

```js
const data = await ctx.data.venueGet({ provider: 'mailerlite', path: '/api/campaigns', params: { 'filter[status]': 'sent', limit: '20' } })
```

## Notes

- Credentials: API key. Get them at https://dashboard.mailerlite.com/integrations/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
