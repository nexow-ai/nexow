# Providers

Nexow integrates with external trading and market-data providers. Each provider has its own API reference under `docs/<provider>/`.

> This page predates and only partially covers the catalog (the finance venues + social venues below, ~30 of 92). For the full venue index — code layout, the four documentation layers, and a table of all 92 venues with doc status — see [`docs/connectors.md`](../../../../docs/connectors.md) at the project root.

| Provider | Status | Markets | Documentation |
| --- | --- | --- | --- |
| [OANDA](oanda/OANDA.md) | Available | Forex, CFDs, metals | [OANDA REST API v20](oanda/OANDA.md) |
| [FXCM](fxcm/FXCM.md) | Available | Forex, index + commodity CFDs | [FXCM Socket REST API](fxcm/FXCM.md) |
| [LMAX Exchange](lmax/LMAX.md) | Available | Forex, metals + index | [LMAX Public Data + Account API](lmax/LMAX.md) |
| [LMAX Digital](lmax-digital/LMAX_DIGITAL.md) | Available | Crypto spot | [LMAX Public Data + Account API](lmax-digital/LMAX_DIGITAL.md) |
| [Binance](binance/BINANCE.md) | Available | Crypto spot + USD-M futures | [Binance REST API](binance/BINANCE.md) |
| [Intrinio](intrinio/INTRINIO.md) | Available | US equities + indices (data only) | [Intrinio Web API](intrinio/INTRINIO.md) |
| [BitMEX](bitmex/BITMEX.md) | Available | Crypto derivatives | [BitMEX REST + WS](bitmex/BITMEX.md) |
| [Deribit](deribit/DERIBIT.md) | Available | Crypto options + futures | [Deribit API v2](deribit/DERIBIT.md) |
| [TradeStation](tradestation/TRADESTATION.md) | Available | US equities, options + futures | [TradeStation API v3](tradestation/TRADESTATION.md) |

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

## LMAX Exchange

Local reference for the [LMAX Public Data API](https://docs.lmax.com/public-data-api/) (keyless FX / metals / index market data, CORS `*`) and the [Account API](https://docs.lmax.com/account-api/) (keyed trading + account). LMAX exposes no OHLC history over HTTP, so live candles are synthesized from the public trade stream and history is a single seed bar.

- **Provider index:** [lmax/LMAX.md](lmax/LMAX.md)
- **Hosts:** data `https://public-data-api.london-demo.lmax.com`; account `https://account-api.london-demo.lmax.com` (demo) / `https://account-api.london.lmax.com` (live)
- **Auth:** keyless public data; keyed trading via client_key_id + secret → HMAC-SHA256 signed `/v1/authenticate` → bearer token
- **Routing:** public data always browser-direct; keyed calls are proxy-only (secret signs server-side, so the browser-direct toggle is locked off)
- **Scope:** market data + trading

## LMAX Digital

Local reference for the [LMAX Public Data API](https://docs.lmax.com/public-data-api/) (keyless crypto-spot market data, CORS `*`) and the [Account API](https://docs.lmax.com/account-api/) (keyed trading + account). Same APIs as LMAX Exchange on the crypto hosts; live candles are synthesized from the trade stream and history is a single seed bar.

- **Provider index:** [lmax-digital/LMAX_DIGITAL.md](lmax-digital/LMAX_DIGITAL.md)
- **Hosts:** data `https://public-data-api.london-digital.lmax.com`; account `https://account-api.digital-uat.lmax.com` (demo) / `https://account-api.london-digital.lmax.com` (live)
- **Auth:** keyless public data; keyed trading via client_key_id + secret → HMAC-SHA256 signed `/v1/authenticate` → bearer token
- **Routing:** public data always browser-direct; keyed calls are proxy-only (secret signs server-side, so the browser-direct toggle is locked off)
- **Scope:** market data + trading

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

Local reference for the [BitMEX API](https://www.bitmex.com/app/apiOverview). Crypto derivatives (perpetual swaps + dated futures). Public market data is keyless; account data and trading use an API key + secret, with a full Testnet demo.

- **Provider index:** [bitmex/BITMEX.md](bitmex/BITMEX.md)
- **Routing:** REST via the Nitro proxy (no CORS); live candles browser-direct over the public WebSocket
- **Environments:** live (`www.bitmex.com`) and testnet (`testnet.bitmex.com`)

## Deribit

Local reference for the [Deribit API v2](https://docs.deribit.com/). Crypto derivatives — options, perpetual swaps and dated futures. Public market data is keyless; account data and trading use an OAuth2 API key (client id + secret), with a full Testnet demo.

- **Provider index:** [deribit/DERIBIT.md](deribit/DERIBIT.md)
- **Accounts (per connection):** settlement currencies `BTC`, `ETH`, `USDC`, `USDT`
- **Routing:** public candles + `chart.trades` WebSocket browser-direct; `private/*` calls via the Nitro proxy (OAuth2 token minted server-side)
- **Environments:** live (`www.deribit.com`) and testnet (`test.deribit.com`)

## TradeStation

Local reference for the [TradeStation API v3](https://api.tradestation.com/docs/). US equities, options and listed futures — bars, balances, positions and order routing. Auth is OAuth2 (a refresh token exchanged for a short-lived access token), so every call routes through the Nitro proxy where the token is minted server-side.

- **Provider index:** [tradestation/TRADESTATION.md](tradestation/TRADESTATION.md)
- **Auth:** OAuth2 — API key (client id) + API secret (client secret) + refresh token (`offline_access` scope); token minted at `signin.tradestation.com/oauth/token`
- **Routing:** all calls (incl. charts) via the Nitro proxy — TradeStation gates market data behind the same OAuth
- **Environments:** live (`api.tradestation.com`) and simulator/paper (`sim-api.tradestation.com`)

## Social connectors

Social venues serve a **feed of normalized posts** (`ctx.data.feed()` → `SocialPost[]`) instead of candles. The keyed platforms each have their own Nitro proxy route (the token transits the server, never persisted); the keyless platforms read public endpoints through the shared guarded open-HTTP proxy (`/api/connections/http`).

| Provider | Auth | Feed addressing | Documentation |
| --- | --- | --- | --- |
| [Telegram](telegram/TELEGRAM.md) | Bot token | bot's chats; `channel` = @channel/title/chat id | [Telegram Bot API](telegram/TELEGRAM.md) |
| [X (Twitter)](twitter/TWITTER.md) | App bearer token (v2 read tier) | `query` = recent search; `channel` = handle | [X API v2](twitter/TWITTER.md) |
| [YouTube](youtube/YOUTUBE.md) | Google API key | `query` = video search; `channel` = UC… id | [YouTube Data API v3](youtube/YOUTUBE.md) |
| [Discord](discord/DISCORD.md) | Bot token | `channel` = channel id (required) | [Discord REST v10](discord/DISCORD.md) |
| [Spotify](spotify/SPOTIFY.md) | Client ID + Secret | `query` = track search; default = new releases | [Spotify Web API](spotify/SPOTIFY.md) |
| [Reddit](reddit/REDDIT.md) | Client ID + Secret (app-only OAuth) | `channel` = subreddit; `query` = site search | [Reddit API](reddit/REDDIT.md) |
| [Hacker News](hackernews/HACKERNEWS.md) | Keyless | default = front page; `query` = story search; `channel` = user | [Algolia HN Search](hackernews/HACKERNEWS.md) |
| [Bluesky](bluesky/BLUESKY.md) | Keyless | default = Discover; `channel` = handle (no keyword search) | [Bluesky AppView](bluesky/BLUESKY.md) |
| [Mastodon](mastodon/MASTODON.md) | Keyless (per instance) | default = trending; `query` = #hashtag; `channel` = @user | [Mastodon REST API](mastodon/MASTODON.md) |
| [Lemmy](lemmy/LEMMY.md) | Keyless (per instance) | default = hot; `query` = post search; `channel` = community | [Lemmy API v3](lemmy/LEMMY.md) |
| [DEV Community](devto/DEVTO.md) | Keyless | default = latest; `query` = tag; `channel` = author | [Forem API v1](devto/DEVTO.md) |
