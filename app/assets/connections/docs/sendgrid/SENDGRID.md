# SendGrid

SendGrid contact lists and sending stats. Official API of sendgrid.com.

**Keyed, read-only.** The user connects their own SendGrid credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sendgrid', path, params })` — `path` is the REST path on `https://api.sendgrid.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `lists` — Marketing lists.

```
GET /v3/marketing/lists
```

```js
const data = await ctx.data.venueGet({ provider: 'sendgrid', path: '/v3/marketing/lists' })
```

### `stats` — Delivery stats since a date.

```
GET /v3/stats?start_date={from}
```

- `from` (required) — Start date (YYYY-MM-DD). e.g. `2026-01-01`

```js
const data = await ctx.data.venueGet({ provider: 'sendgrid', path: '/v3/stats', params: { start_date: '2026-01-01' } })
```

## Notes

- Credentials: API key. Get them at https://app.sendgrid.com/settings/api_keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
