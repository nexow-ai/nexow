# CoinMarketCap

CoinMarketCap cryptocurrency rankings and prices. Official API of coinmarketcap.com.

**Keyed, read-only.** The user connects their own CoinMarketCap credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'coinmarketcap', path, params })` — `path` is the REST path on `https://pro-api.coinmarketcap.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `top` — Top cryptocurrencies.

```
GET /v1/cryptocurrency/listings/latest?limit=20&convert=EUR
```

```js
const data = await ctx.data.venueGet({ provider: 'coinmarketcap', path: '/v1/cryptocurrency/listings/latest', params: { limit: '20', convert: 'EUR' } })
```

## Notes

- Credentials: API key. Get them at https://pro.coinmarketcap.com/account
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
