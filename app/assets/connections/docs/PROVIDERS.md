# Providers

Nexow integrates with external trading and market-data providers. Each provider has its own API reference under `docs/<provider>/`.

| Provider | Status | Markets | Documentation |
| --- | --- | --- | --- |
| [OANDA](oanda/OANDA.md) | Available | Forex, CFDs, metals | [OANDA REST API v20](oanda/OANDA.md) |
| [FXCM](fxcm/FXCM.md) | Available | Forex, index + commodity CFDs | [FXCM Socket REST API](fxcm/FXCM.md) |
| [Binance](binance/BINANCE.md) | Available | Crypto spot + USD-M futures | [Binance REST API](binance/BINANCE.md) |
| [Intrinio](intrinio/INTRINIO.md) | Available | US equities + indices (data only) | [Intrinio Web API](intrinio/INTRINIO.md) |
| [BitMEX](bitmex/BITMEX.md) | Coming soon | Crypto derivatives | — |

## OANDA

Local reference for the [OANDA v20 REST API](https://developer.oanda.com/rest-live-v20/) and [ForexLabs](https://developer.oanda.com/docs/jp/v1/forex-labs/) analytics API. Covers account management, orders, trades, positions, transactions, pricing, and market analytics.

- **Provider index:** [oanda/OANDA.md](oanda/OANDA.md)
- **v20 index:** [oanda/v20/V20.md](oanda/v20/V20.md)
- **Definitions:** 9 documents, 168 types — [oanda/v20/definitions/](oanda/v20/definitions/)
- **v20 endpoints:** 6 documents, 32 routes — [oanda/v20/endpoints/](oanda/v20/endpoints/)
- **ForexLabs:** 1 document, 6 routes — [oanda/forexlabs/FOREXLABS.md](oanda/forexlabs/FOREXLABS.md)
- **Environments:** live (`api-fxtrade.oanda.com`) and practice (`api-fxpractice.oanda.com`)

## FXCM

Local reference for the [FXCM Socket REST API](https://fxcm-rest.readthedocs.io/en/latest/socketrestapispecs.html). Covers candles, trading tables (account, positions, orders) and order execution for FX plus index/commodity CFDs.

- **Provider index:** [fxcm/FXCM.md](fxcm/FXCM.md)
- **Auth:** persistent access token (Trading Station Web); each call carries a `Bearer <socket_id><token>` header (socket_id from a socket.io handshake)
- **Environments:** demo (`api-demo.fxcm.com`) and live (`api.fxcm.com`)

## Binance

Local reference for the [Binance Spot](https://developers.binance.com/docs/binance-spot-api-docs) and [USDⓈ-M Futures](https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info) REST APIs. Public market data is keyless; account data and trading (Spot + USD-M Futures) use API keys, with a full Testnet demo environment.

- **Provider index:** [binance/BINANCE.md](binance/BINANCE.md)
- **Spot REST:** [binance/spot/SPOT.md](binance/spot/SPOT.md)
- **USD-M Futures REST:** [binance/futures/USDM-FUTURES.md](binance/futures/USDM-FUTURES.md)
- **Markets (per connection account):** `spot`, `usdm`
- **Environments:** live (`api.binance.com` / `fapi.binance.com`) and testnet (`testnet.binance.vision` / `demo-fapi.binance.com`)

## Intrinio

Local reference for the [Intrinio Web API](https://docs.intrinio.com/documentation/web_api). Data-only US equities and indices — intraday price intervals plus EOD stock prices, addressed by REST path under a single base URL.

- **Provider index:** [intrinio/INTRINIO.md](intrinio/INTRINIO.md)
- **Base URL:** `https://api-v2.intrinio.com`
- **Auth:** `?api_key=YOUR_KEY` query parameter (CORS-friendly — browser-direct capable, like Alpha Vantage)
- **Scope:** data only (no trading)

## BitMEX

BitMEX connector documentation is planned. See [bitmex/BITMEX.md](bitmex/BITMEX.md) for status updates.
