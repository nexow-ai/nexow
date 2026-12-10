# ActiveCampaign

ActiveCampaign contacts and deals. Official API of activecampaign.com.

**Keyed, read-only.** The user connects their own ActiveCampaign credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'activecampaign', path, params })` — `path` is the REST path on `https://<account>.api-us1.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's account (xxx.api-us1.com) by the server — keep it literal.

## Endpoints

### `contacts` — Search contacts.

```
GET /api/3/contacts?search={query}&limit=25
```

- `query` (default `''`) — Search text. e.g. `ana`

```js
const data = await ctx.data.venueGet({ provider: 'activecampaign', path: '/api/3/contacts', params: { search: 'ana', limit: '25' } })
```

### `deals` — Deals.

```
GET /api/3/deals?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'activecampaign', path: '/api/3/deals', params: { limit: '25' } })
```

## Notes

- Credentials: Account (xxx.api-us1.com) + API key. Get them at https://help.activecampaign.com/hc/en-us/articles/207317590
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
