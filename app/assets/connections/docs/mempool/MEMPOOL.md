# mempool.space

Bitcoin network fees and state. Official API of mempool.space.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `fees` — Recommended Bitcoin fees (sat/vB).

```
GET https://mempool.space/api/v1/fees/recommended
```

```js
const res = await ctx.data.http({ url: `https://mempool.space/api/v1/fees/recommended`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "fastestFee": 2,
 "halfHourFee": 1,
 "hourFee": 1,
 "economyFee": 1,
 "minimumFee": 1
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
