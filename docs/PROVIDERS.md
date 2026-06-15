# Providers

Nexow integrates with external trading and market-data providers. Each provider has its own API reference under `docs/<provider>/`.

| Provider | Status | Markets | Documentation |
| --- | --- | --- | --- |
| [OANDA](oanda/OANDA.md) | Available | Forex, CFDs, metals | [OANDA REST API v20](oanda/OANDA.md) |
| [BitMEX](bitmex/BITMEX.md) | Coming soon | Crypto derivatives | — |

## OANDA

Local reference for the [OANDA v20 REST API](https://developer.oanda.com/rest-live-v20/). Covers account management, orders, trades, positions, transactions, and pricing — including REST and streaming endpoints.

- **Index:** [oanda/OANDA.md](oanda/OANDA.md)
- **Definitions:** 9 documents, 168 types — [oanda/definitions/](oanda/definitions/)
- **Endpoints:** 6 documents, 32 routes — [oanda/endpoints/](oanda/endpoints/)
- **Environments:** live (`api-fxtrade.oanda.com`) and practice (`api-fxpractice.oanda.com`)

## BitMEX

BitMEX connector documentation is planned. See [bitmex/BITMEX.md](bitmex/BITMEX.md) for status updates.
