# Plausible

Your site visits in Plausible, cookie-free. Official API of plausible.io.

**Keyed, read-only.** The user connects their own Plausible credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'plausible', path, params })` — `path` is the REST path on `https://plausible.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/api/v2/query` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `stats` — Visitors, pageviews and bounce rate for a period.

```
POST /api/v2/query
```

- `site` (required) — Site domain. e.g. `miweb.com`
- `period` (default `7d`) — day, 7d, 30d, month, 6mo, 12mo. e.g. `7d`

```js
const data = await ctx.data.venueGet({ provider: 'plausible', path: '/api/v2/query', params: { body: JSON.stringify({"site_id":"miweb.com","metrics":["visitors","pageviews","bounce_rate","visit_duration"],"date_range":"7d"}) } })
```

### `top_pages` — Most visited pages.

```
POST /api/v2/query
```

- `site` (required) — Site domain. e.g. `miweb.com`
- `period` (default `7d`) — Period. e.g. `7d`

```js
const data = await ctx.data.venueGet({ provider: 'plausible', path: '/api/v2/query', params: { body: JSON.stringify({"site_id":"miweb.com","metrics":["visitors"],"date_range":"7d","dimensions":["event:page"],"pagination":{"limit":15}}) } })
```

## Notes

- Credentials: API key. Get them at https://plausible.io/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
