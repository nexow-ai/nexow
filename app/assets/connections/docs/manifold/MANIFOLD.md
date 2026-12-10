# Manifold

Community prediction markets. Official API of manifold.markets.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Manifold markets (question, probability).

```
GET https://api.manifold.markets/v0/search-markets?term={query}&limit=10
```

- `query` (required) — Search text. e.g. `election`

```js
const res = await ctx.data.http({ url: `https://api.manifold.markets/v0/search-markets?term=${encodeURIComponent('election')}&limit=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "id": "l2Cp2cshyL",
  "creatorId": "j3qXHWAZS4b37tlcY3u22l1D1qF3",
  "creatorUsername": "Jack1",
  "creatorName": "Jack",
  "createdTime": 1793830416569,
  "creatorAvatarUrl": "https://firebasestorage.googleapis.com/v0/b/mantic-market…",
  "closeTime": 1797119940000,
  "question": "Who will win Louisiana’s 6th US House District Runoff ele…",
  "slug": "who-will-win-louisianas-6th-us-hous",
  "url": "https://manifold.markets/Jack1/who-will-win-louisianas-6t…",
  "totalLiquidity": 2000,
  "outcomeType": "MULTIPLE_CHOICE",
  "mechanism": "cpmm-multi-2",
  "volume": 8118.389240258171
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
