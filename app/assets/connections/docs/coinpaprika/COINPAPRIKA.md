# CoinPaprika

Global crypto market and coin profiles. Official API of coinpaprika.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `global` — Global crypto market overview (market cap, volume, BTC dominance).

```
GET https://api.coinpaprika.com/v1/global
```

```js
const res = await ctx.data.http({ url: `https://api.coinpaprika.com/v1/global`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "market_cap_usd": 1821210351983,
 "volume_24h_usd": 113881010672,
 "bitcoin_dominance_percentage": 52.9,
 "cryptocurrencies_number": 12025,
 "market_cap_ath_value": 4823580636226,
 "market_cap_ath_date": "2025-10-05T10:10:00Z",
 "volume_24h_ath_value": 2461621335224,
 "volume_24h_ath_date": "2022-03-26T03:05:00Z",
 "volume_24h_percent_from_ath": -95.37,
 "volume_24h_percent_to_ath": 2061.57,
 "market_cap_change_24h": -0.65,
 "volume_24h_change_24h": 32.09,
 "last_updated": 1796900496
}
```

### `ticker` — Ticker of a coin by CoinPaprika id (e.g. btc-bitcoin).

```
GET https://api.coinpaprika.com/v1/tickers/{id}
```

- `id` (required) — CoinPaprika id. e.g. `eth-ethereum`

```js
const res = await ctx.data.http({ url: `https://api.coinpaprika.com/v1/tickers/${encodeURIComponent('eth-ethereum')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "id": "eth-ethereum",
 "name": "Ethereum",
 "symbol": "ETH",
 "rank": 2,
 "total_supply": 122290695,
 "max_supply": 0,
 "beta_value": 1.32129,
 "first_data_at": "2015-08-07T00:00:00Z",
 "last_updated": "2026-12-10T11:02:05Z",
 "quotes": {
  "USD": {
   "price": 1467.1929390160826,
   "volume_24h": 9363134281.053688,
   "volume_24h_change_24h": 33.599998474121094,
   "market_cap": 179424044211,
   "market_cap_change_24h": 1.850000023841858,
   "percent_change_15m": 0.15000000596046448,
   "percent_change_30m": 0.20999999344348907,
   "percent_change_1h": 0.20000000298023224,
   "percent_change_6h": -0.8700000047683716,
   "percent_change_12h": -2.5799999237060547,
   "percent_change_24h": 1.850000023841858,
   "percent_change_7d": -3.190000057220459,
   "percent_change_30d": -28.739999771118164,
   "percent_change_1y": -54.130001068115234
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
