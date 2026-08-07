# OANDA

Local reference for OANDA APIs used in Nexow. Derived from the official documentation and cleaned for offline use.

## How Nexow exposes OANDA (read this first)

- **Symbols** are underscored pairs: `EUR_USD`, `GBP_JPY`, `XAU_USD`. `EUR/USD`, `EUR-USD` and `eurusd` are normalized to the underscore form (a 6-letter token is split 3/3); anything else is uppercased and passed through.
- **Intervals** map to v20 `CandlestickGranularity`: `1m→M1, 2m→M2, 5m→M5, 10m→M10, 15m→M15, 30m→M30, 1h→H1, 2h→H2, 4h→H4, 6h→H6, 8h→H8, 12h→H12, 1d→D, 1w→W, 1M→M`. **Anything unmapped falls back to `H1`**, and an omitted interval defaults to `1h`.
- **Capabilities:** `ctx.data.history(...)`, `subscribe(...)`, `account(...)`, `positions(...)`, `order(...)`, `closePosition(...)`. There is no raw-REST surface, so widgets can only reach the endpoints below. Live candles **poll** the candles endpoint (2s for M1/M2, 5s for other minute granularities, 15s otherwise) — the v20 pricing stream is not used.
- **Multi-account:** one token reaches many accounts; all are discovered at connect and targeted with the optional `account` field.
- **Environment:** `practice` (`api-fxpractice.oanda.com`) or `live` (`api-fxtrade.oanda.com`), chosen at connect. A token only works on the environment it was created for (a mismatch is a 401).

### Endpoints Nexow actually calls (all under `/v3/`)

| Purpose | Call |
| --- | --- |
| Discover accounts | `GET /v3/accounts`, then `GET /v3/accounts/{id}/summary` |
| Candles | `GET /v3/accounts/{id}/instruments/{instrument}/candles?granularity=&count=&price=M` |
| Account summary | `GET /v3/accounts/{id}/summary` |
| Positions | `GET /v3/accounts/{id}/openPositions` |
| Place order | `POST /v3/accounts/{id}/orders` `{ order: { type: MARKET\|LIMIT, instrument, units, timeInForce, positionFill: 'DEFAULT', price?, takeProfitOnFill?, stopLossOnFill? } }` |
| Close position | `PUT /v3/accounts/{id}/positions/{instrument}/close` `{ longUnits: 'ALL', shortUnits: 'ALL' }` |

- Candles are requested with `price=M` (**mid**), so `Candle` OHLC come from `candles[].mid` and `volume` from `candles[].volume`; incomplete candles are included. `count` is clamped to 1…5000 (default 300).
- **Orders:** `units` are signed (positive = buy/long). Default `timeInForce` is `FOK` for market orders and `GTC` for limits; `takeProfit`/`stopLoss` ride as `takeProfitOnFill`/`stopLossOnFill`. Units are truncated to whole units.
- **Close** sends `longUnits: 'ALL'` and/or `shortUnits: 'ALL'` — pass `side` to close only one leg; with no `side` **both** legs are closed.
- **Routing:** proxy by default (`/api/connections/oanda`, which allows GET/POST/PUT/PATCH on `/v3/` paths only). OANDA is also **browser-direct capable** — its v20 CORS preflight whitelists `Authorization`/`Content-Type`/`Accept-Datetime-Format` — behind the `nexow:oanda-direct` flag. Both modes return identical JSON.

## API surfaces

| Surface | Index | Description |
| --- | --- | --- |
| **v20 REST** | [v20/V20.md](v20/V20.md) | Trading engine — accounts, orders, trades, positions, transactions, pricing (REST + streaming). |
| **ForexLabs** | [forexlabs/FOREXLABS.md](forexlabs/FOREXLABS.md) | Market analytics — economic calendar, COT, spreads, sentiment, Autochartist signals (`labs/v1/`). |

Both surfaces use the same bearer token and base URLs (`api-fxtrade.oanda.com` / `api-fxpractice.oanda.com`).

> ⚠️ **Only the v20 `/v3/` surface is reachable from a widget.** The proxy rejects any path that doesn't start with `/v3/`, and the adapter exposes no raw-REST method — so the **ForexLabs (`labs/v1/`) analytics endpoints below are reference only** and cannot be called from generated widget code. Likewise, the v20 pricing/transaction **streaming** endpoints documented in the tree are not wired: live candles poll `…/candles`.

## Quick links

### v20 REST

- **Definitions:** 9 documents, 168 types — [v20/definitions/](v20/definitions/)
- **Endpoints:** 6 documents, 32 routes — [v20/endpoints/](v20/endpoints/)

### ForexLabs

- **Endpoints:** 1 document, 6 routes — [forexlabs/endpoints/ForexLabs.md](forexlabs/endpoints/ForexLabs.md)

## External references

- [Official OANDA v20 documentation](https://developer.oanda.com/rest-live-v20/)
- [Official ForexLabs documentation (Japanese)](https://developer.oanda.com/docs/jp/v1/forex-labs/)
- [Authentication](https://developer.oanda.com/rest-live-v20/authentication/)
