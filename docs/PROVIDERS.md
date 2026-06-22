# Providers

Nexow integrates with external trading and market-data providers. Each provider has its own API reference under `docs/<provider>/`.

| Provider | Status | Markets | Documentation |
| --- | --- | --- | --- |
| [OANDA](oanda/OANDA.md) | Available | Forex, CFDs, metals | [OANDA REST API v20](oanda/OANDA.md) |
| [BitMEX](bitmex/BITMEX.md) | Coming soon | Crypto derivatives | — |

## OANDA

Local reference for the [OANDA v20 REST API](https://developer.oanda.com/rest-live-v20/) and [ForexLabs](https://developer.oanda.com/docs/jp/v1/forex-labs/) analytics API. Covers account management, orders, trades, positions, transactions, pricing, and market analytics.

- **Provider index:** [oanda/OANDA.md](oanda/OANDA.md)
- **v20 index:** [oanda/v20/V20.md](oanda/v20/V20.md)
- **Definitions:** 9 documents, 168 types — [oanda/v20/definitions/](oanda/v20/definitions/)
- **v20 endpoints:** 6 documents, 32 routes — [oanda/v20/endpoints/](oanda/v20/endpoints/)
- **ForexLabs:** 1 document, 6 routes — [oanda/forexlabs/FOREXLABS.md](oanda/forexlabs/FOREXLABS.md)
- **Environments:** live (`api-fxtrade.oanda.com`) and practice (`api-fxpractice.oanda.com`)

## BitMEX

BitMEX connector documentation is planned. See [bitmex/BITMEX.md](bitmex/BITMEX.md) for status updates.
