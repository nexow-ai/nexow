# AbuseIPDB

Whether an IP has been reported for attacks or spam. Official API of abuseipdb.com.

**Keyed, read-only.** The user connects their own AbuseIPDB credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'abuseipdb', path, params })` — `path` is the REST path on `https://api.abuseipdb.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `check` — Reports about an IP.

```
GET /api/v2/check?ipAddress={ip}&maxAgeInDays=90
```

- `ip` (required) — IP address. e.g. `118.25.6.39`

```js
const data = await ctx.data.venueGet({ provider: 'abuseipdb', path: '/api/v2/check', params: { ipAddress: '118.25.6.39', maxAgeInDays: '90' } })
```

## Notes

- Credentials: API key. Get them at https://www.abuseipdb.com/account/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
