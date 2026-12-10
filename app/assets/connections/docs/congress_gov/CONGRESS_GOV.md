# Congress.gov

US Congress bills and votes. Official API of congress.gov.

**Keyed, read-only.** The user connects their own Congress.gov credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'congress_gov', path, params })` — `path` is the REST path on `https://api.congress.gov`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `bills` — Latest bills.

```
GET /v3/bill?format=json&limit=15
```

```js
const data = await ctx.data.venueGet({ provider: 'congress_gov', path: '/v3/bill', params: { format: 'json', limit: '15' } })
```

## Notes

- Credentials: API key. Get them at https://api.congress.gov/sign-up/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
