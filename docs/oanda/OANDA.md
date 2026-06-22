# OANDA

Local reference for OANDA APIs used in Nexow. Derived from the official documentation and cleaned for offline use.

## API surfaces

| Surface | Index | Description |
| --- | --- | --- |
| **v20 REST** | [v20/V20.md](v20/V20.md) | Trading engine — accounts, orders, trades, positions, transactions, pricing (REST + streaming). |
| **ForexLabs** | [forexlabs/FOREXLABS.md](forexlabs/FOREXLABS.md) | Market analytics — economic calendar, COT, spreads, sentiment, Autochartist signals (`labs/v1/`). |

Both surfaces use the same bearer token and base URLs (`api-fxtrade.oanda.com` / `api-fxpractice.oanda.com`).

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
