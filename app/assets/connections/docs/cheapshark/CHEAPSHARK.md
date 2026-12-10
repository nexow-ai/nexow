# CheapShark

PC game deals on Steam and other stores. Official API of cheapshark.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `deals` — Current deals for a game title.

```
GET https://www.cheapshark.com/api/1.0/deals?title={query}&pageSize=8
```

- `query` (required) — Search text. e.g. `Cyberpunk`

```js
const res = await ctx.data.http({ url: `https://www.cheapshark.com/api/1.0/deals?title=${encodeURIComponent('Cyberpunk')}&pageSize=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "internalName": "CYBERPUNK2077",
  "title": "Cyberpunk 2077",
  "metacriticLink": "/game/cyberpunk-2077/",
  "dealID": "ezTZN4WxuyjkES3Kd8g8u6%2BmOKCOxPZacQz798UprZk%3D",
  "storeID": "1",
  "gameID": "202350",
  "salePrice": "17.99",
  "normalPrice": "59.99",
  "isOnSale": "1",
  "savings": "70.011669",
  "metacriticScore": "86",
  "steamRatingText": "Very Positive",
  "steamRatingPercent": "89",
  "steamRatingCount": "407892"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
