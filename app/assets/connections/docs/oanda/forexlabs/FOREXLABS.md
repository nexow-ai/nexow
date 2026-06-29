# OANDA ForexLabs API

Local reference for the [OANDA ForexLabs](https://developer.oanda.com/docs/jp/v1/forex-labs/) (`labs/v1/`) endpoints. Derived from the official documentation (primarily published in Japanese) and cleaned for offline use in Nexow.

ForexLabs is a **separate API surface** from the v20 trading API documented in [V20.md](../v20/V20.md). It provides market analytics, sentiment, economic calendar data, and third-party signals — not order execution.

## Overview

All ForexLabs endpoints:

- Use the **same REST base URLs** as v20 (`api-fxtrade.oanda.com` / `api-fxpractice.oanda.com`)
- Require **Bearer token** authentication in the `Authorization` header (same personal access token as v20)
- Are **not available** from the legacy sandbox environment
- May change; OANDA describes the service as still under development

| Environment | REST base URL |
| --- | --- |
| Live | `https://api-fxtrade.oanda.com` |
| Practice | `https://api-fxpractice.oanda.com` |

There is **no dedicated news headline feed**. The economic calendar includes scheduled events (central bank meetings, speeches) alongside indicator releases.

### Service availability notes

| Feature | Status |
| --- | --- |
| Calendar, COT, spreads, position ratios, Autochartist | Documented and generally available |
| `labs/v1/orderbook_data` | Documented; [OANDA discontinued order book API access on 2024-09-14](https://help.oanda.jp/oanda/info_and_news/show/30) — treat as deprecated |
| v20 `GET /v3/instruments/{instrument}/orderBook` and `.../positionBook` | Added in v20 3.0.25; same 2024-09-14 discontinuation applies |

## Endpoints

HTTP operations with request parameters, response schemas, and curl examples. See [endpoints/ForexLabs.md](endpoints/ForexLabs.md).

| Route | Description |
| --- | --- |
| `GET /labs/v1/calendar` | Economic calendar for an instrument's currencies (up to 1 year). |
| `GET /labs/v1/historical_position_ratios` | OANDA client long/short positioning snapshots (up to 1 year). |
| `GET /labs/v1/spreads` | Historical min/max/avg spreads in 15-minute buckets (up to 1 year). |
| `GET /labs/v1/commitments_of_traders` | CFTC Commitments of Traders (COT) data (up to 4 years). |
| `GET /labs/v1/orderbook_data` | Historical OANDA order book snapshots (deprecated). |
| `GET /labs/v1/signal/autochartist` | Autochartist chart pattern and key-level signals. |

**6 endpoints** in one document.

<details>
<summary>All endpoints</summary>

- `GET /labs/v1/calendar` — Economic calendar events for currencies related to the requested instrument. ([doc](endpoints/ForexLabs.md#get-labsv1calendar))
- `GET /labs/v1/historical_position_ratios` — Historical long-position ratio snapshots for OANDA traders on supported instruments. ([doc](endpoints/ForexLabs.md#get-labsv1historical_position_ratios))
- `GET /labs/v1/spreads` — Historical spread statistics at 15-minute intervals. ([doc](endpoints/ForexLabs.md#get-labsv1spreads))
- `GET /labs/v1/commitments_of_traders` — CFTC IMM futures positioning for supported instruments. ([doc](endpoints/ForexLabs.md#get-labsv1commitments_of_traders))
- `GET /labs/v1/orderbook_data` — Historical order book snapshots by price level (deprecated). ([doc](endpoints/ForexLabs.md#get-labsv1orderbook_data))
- `GET /labs/v1/signal/autochartist` — Autochartist "Our Favourites" pattern and key-level signals. ([doc](endpoints/ForexLabs.md#get-labsv1signalautochartist))

</details>

## External references

- [Official ForexLabs documentation (Japanese)](https://developer.oanda.com/docs/jp/v1/forex-labs/)
- [OANDA v20 REST API](../v20/V20.md)
- [OANDA provider index](../OANDA.md)
- [OANDA v20 authentication](https://developer.oanda.com/rest-live-v20/authentication/)
- [OANDA FX Labs product page](https://www.oanda.com/forex-trading/analysis/forex-labs)
