# EIA

Official US energy data: oil, gas and electricity. Official API of eia.gov.

**Keyed, read-only.** The user connects their own EIA credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'eia', path, params })` — `path` is the REST path on `https://api.eia.gov`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `brent` — Daily Brent crude spot price.

```
GET /v2/petroleum/pri/spt/data/?frequency=daily&data[0]=value&facets[series][]=RBRTE&sort[0][column]=period&sort[0][direction]=desc&length=10
```

```js
const data = await ctx.data.venueGet({ provider: 'eia', path: '/v2/petroleum/pri/spt/data/', params: { frequency: 'daily', 'data[0]': 'value', 'facets[series][]': 'RBRTE', 'sort[0][column]': 'period', 'sort[0][direction]': 'desc', length: '10' } })
```

## Notes

- Credentials: API key. Get them at https://www.eia.gov/opendata/register.php
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
