# Connectors (venues) — index

Nexow calls a "connector" (also "connection" or "venue") any external broker,
exchange, database, wallet, social platform, or service that a widget can pull
data from or act on. 92 venues are catalogued as of 2026-08-07 — 91 `available`, 1 `coming_soon`. This page is the map: where the code lives, where each layer
of documentation lives, and the full venue list with doc status. It complements,
not replaces, two deeper docs:

- **[provider-capabilities.md](./provider-capabilities.md)** — the adapter
  contract (`MarketProvider`), the capability-scoped-optional-method pattern,
  and how to add a new normalized data shape.
- **[browser-direct-connectors.md](./browser-direct-connectors.md)** — the
  opt-in CORS-direct path, its security model, and the per-venue CORS matrix.

See also [architecture.md § 13 Connector data flow](./architecture.md#13-connector-data-flow)
for the widget → bridge → adapter → (direct or proxy) → venue diagram.

## Where the code lives

```
app/connections/
├── index.ts                 — public re-export surface
├── connectionCatalog.ts     — merges connections_venues.json + PROVIDERS into CatalogVenue[]
├── connectionDb.ts          — IndexedDB persistence for saved connections
├── connectionDocs.ts        — client-side lazy loader for per-venue markdown docs
├── connectionTypes.ts       — the Connection/ConnectionAccount persistent model
├── contract.ts              — normalized data shapes (Candle, AccountSummary, QueryResult, VectorPoint, SocialPost, …)
├── credentials.ts           — credential availability handling (vault-unreachable case)
├── publicApiDirectory.ts    — the keyless "Public APIs" directory (separate from the venue catalog)
└── providers/                — the executable adapters, one file per venue
    ├── index.ts               — public re-export of registry + types
    ├── <venue-id>.ts           — 91 files, kebab-case venue id (oanda.ts, alpha-vantage.ts, metamask.ts, …)
    └── lib/                    — shared machinery (types.ts, registry.ts, direct.ts, evmWallet.ts, wallet.ts, …)
```

**Server side**, mirroring 1:1 by venue id: `server/api/connections/<venue-id>.post.ts`
— the Nitro proxy each adapter falls back to (and the only path for keyed/secret
calls). Shared server utils: `server/utils/cloudConnections.ts`, `server/utils/connectionDocs.ts`.

**UI layer:** `app/components/connections/{ConnectionsCatalog.vue, ConnectionsPanel.vue, VenueDetail.vue}`,
composables in `app/composables/connections/{useConnections.ts, useConnectionsPanel.ts, useConnectionDirect.ts}`.

**Data:** `app/assets/connections/connections_venues.json` — the 92-entry static
venue metadata (name, notes, region, asset classes, `docs: string[]`, links, auth
fields). `app/connections/connectionCatalog.ts` merges this with the executable
`PROVIDERS` registry to derive what the catalog UI actually shows (`available`,
`capabilities`, `beta`).

**Naming convention:** file name = kebab-case venue id; the exported object is
camelCase; it's registered into `PROVIDERS: Record<string, MarketProvider>` in
`app/connections/providers/lib/registry.ts`. A handful of catalog ids differ
from the export name via an explicit registry key (`lmax_digital: lmaxDigital`,
`polygon_io: massive` — a legacy alias kept for connections stored before the
Polygon.io → Massive rebrand).

## The four documentation layers

Every venue's documentation is assembled from up to four places — check all of
them before assuming a venue is undocumented:

1. **Header comment in `providers/<venue-id>.ts`.** What the venue is, its auth
   model, and the browser-direct-vs-proxy routing decision. Present on every
   file; depth varies from 2 lines (simple keyless services) to a dozen
   (OANDA's security-model writeup).
2. **The `description` field on the exported `MarketProvider` object.** One
   line, shown in the catalog UI card.
3. **`notes` in `connections_venues.json`.** One line of dimmed help text
   shown under the venue name in the catalog and detail panel.
4. **Per-venue markdown doc(s)** under `app/assets/connections/docs/<venue-id>/*.md`,
   referenced by the venue's `docs: string[]` in `connections_venues.json`.
   Rendered in full at the bottom of `VenueDetail.vue`, and — this is the part
   that matters most for correctness — **pulled by the AI codegen tool loop**
   (`get_venue_doc` in `app/codegen/widgetPrompt.ts`) as the ground-truth API
   reference the model reads before writing widget code that calls that venue.
   Write these as terse, field-semantics reference docs (see `metamask/METAMASK.md`
   for the house style), not prose explainers — the primary reader is the model,
   not a human skimming.

`app/assets/connections/docs/PROVIDERS.md` is a hand-maintained, **partial**
index (originally 9 finance + 11 social venues) that predates this page; treat
this file as the canonical index going forward and `PROVIDERS.md` as
supplementary detail for the venues it already covers.

## Adding a new venue

1. Drop `app/connections/providers/<venue-id>.ts` implementing `MarketProvider`
   (`app/connections/providers/lib/types.ts`) and register it in
   `app/connections/providers/lib/registry.ts` (`PROVIDERS` + `PROVIDER_LIST`).
2. Add its metadata to `app/assets/connections/connections_venues.json` (id,
   name, kind/venue_type, asset classes, auth fields, notes, links).
3. If the venue needs a keyed/secret call, add `server/api/connections/<venue-id>.post.ts`.
4. If its data doesn't fit `Candle`, read
   [provider-capabilities.md](./provider-capabilities.md) before adding a new
   optional method — the seam is added by the first real adapter that needs
   it, not speculatively.
5. If its API is CORS-permitting, read
   [browser-direct-connectors.md](./browser-direct-connectors.md)'s "How to add
   a new direct-capable venue" recipe.
6. Write `app/assets/connections/docs/<venue-id>/<VENUE>.md` and list it in the
   venue's `docs: string[]`. This is what the model reads at generation time —
   don't skip it because the adapter is small.

## All venues

### Brokers (trading + account)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Alpaca | `alpaca` | keyed | Y | [ALPACA.md](../app/assets/connections/docs/alpaca/ALPACA.md) |
| Charles Schwab | `charles_schwab` | keyed | Y | — |
| FXCM | `fxcm` | keyed | Y | [FXCM.md](../app/assets/connections/docs/fxcm/FXCM.md) |
| Interactive Brokers | `interactive_brokers` | keyed | Y | [INTERACTIVE_BROKERS.md](../app/assets/connections/docs/interactive-brokers/INTERACTIVE_BROKERS.md) |
| OANDA | `oanda` | keyed | Y | [OANDA.md](../app/assets/connections/docs/oanda/OANDA.md) |
| Rithmic | `rithmic` | keyed | Y | [RITHMIC.md](../app/assets/connections/docs/rithmic/RITHMIC.md) |
| Robinhood | `robinhood` | keyed | Y | — |
| Saxo Bank | `saxo_bank` | keyed | Y | — |
| TradeStation | `tradestation` | keyed | Y | [TRADESTATION.md](../app/assets/connections/docs/tradestation/TRADESTATION.md) |
| Tradovate | `tradovate` | keyed | Y | — |
| tastytrade | `tastytrade` | keyed | Y | — |

### Exchanges (crypto, trading + account)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Binance | `binance` | keyed | Y | [BINANCE.md](../app/assets/connections/docs/binance/BINANCE.md) |
| BitMEX | `bitmex` | keyed | Y | [BITMEX.md](../app/assets/connections/docs/bitmex/BITMEX.md) |
| Bybit | `bybit` | keyed | Y | — |
| Coinbase | `coinbase` | keyed | Y | [COINBASE.md](../app/assets/connections/docs/coinbase/COINBASE.md) |
| Deribit | `deribit` | keyed | Y | [DERIBIT.md](../app/assets/connections/docs/deribit/DERIBIT.md) |
| Kraken | `kraken` | keyed | Y | [KRAKEN.md](../app/assets/connections/docs/kraken/KRAKEN.md), [KRAKEN_FUTURES.md](../app/assets/connections/docs/kraken/futures/KRAKEN_FUTURES.md) |
| KuCoin | `kucoin` | keyed | Y | — |
| LMAX Digital | `lmax_digital` | keyed | Y | [LMAX_DIGITAL.md](../app/assets/connections/docs/lmax-digital/LMAX_DIGITAL.md) |
| LMAX Exchange | `lmax` | keyed | Y | [LMAX.md](../app/assets/connections/docs/lmax/LMAX.md) |
| OKX | `okx` | keyed | Y | — |

### Prediction exchanges

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Kalshi | `kalshi` | keyed | Y | [KALSHI.md](../app/assets/connections/docs/kalshi/KALSHI.md) |
| PredictIt | `predictit` | keyless |  | — |

### Market data providers (data only)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Alpha Vantage | `alpha_vantage` | keyed |  | [ALPHA_VANTAGE.md](../app/assets/connections/docs/alpha-vantage/ALPHA_VANTAGE.md) |
| Databento | `databento` | keyed |  | — |
| EODHD | `eodhd` | keyed |  | — |
| Finnhub | `finnhub` | keyed |  | — |
| IQFeed (DTN) | `iqfeed` | keyed |  | [IQFEED.md](../app/assets/connections/docs/iqfeed/IQFEED.md) |
| Intrinio | `intrinio` | keyed |  | [INTRINIO.md](../app/assets/connections/docs/intrinio/INTRINIO.md) |
| Massive (ex Polygon.io) | `massive` | keyed |  | [MASSIVE.md](../app/assets/connections/docs/massive/MASSIVE.md) |
| Polygon.io | `polygon_io` | keyed |  | [MASSIVE.md](../app/assets/connections/docs/massive/MASSIVE.md) |
| Trading Economics | `trading_economics` | keyed |  | [TRADING-ECONOMICS.md](../app/assets/connections/docs/trading-economics/TRADING-ECONOMICS.md) |
| Twelve Data | `twelve_data` | keyed |  | — |

### DEXes (on-chain)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Curve Finance | `curve_finance` | keyless |  | — |
| Hyperliquid | `hyperliquid` | keyed |  | — |
| Jupiter | `jupiter` | keyed |  | — |
| PancakeSwap | `pancakeswap` | keyless |  | — |
| Polymarket | `polymarket` | keyed |  | [POLYMARKET.md](../app/assets/connections/docs/polymarket/POLYMARKET.md) |
| Uniswap *(coming soon)* | `uniswap` | keyed |  | — |

### Aggregators

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| CCXT | `ccxt` | keyed |  | — |
| Dome | `dome` | keyed |  | — |

### Databases

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| BigQuery | `bigquery` | keyed |  | — |
| ClickHouse | `clickhouse` | keyed |  | [CLICKHOUSE.md](../app/assets/connections/docs/clickhouse/CLICKHOUSE.md) |
| Milvus | `milvus` | keyed |  | — |
| MongoDB | `mongodb` | keyed |  | — |
| MySQL | `mysql` | keyed |  | — |
| Pinecone | `pinecone` | keyed |  | — |
| PostgreSQL | `postgres` | keyed |  | [POSTGRES.md](../app/assets/connections/docs/postgres/POSTGRES.md) |
| Qdrant | `qdrant` | keyed |  | [QDRANT.md](../app/assets/connections/docs/qdrant/QDRANT.md) |
| Snowflake | `snowflake` | keyed |  | — |
| Weaviate | `weaviate` | keyed |  | — |

### Wallets (watch-only)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Coinbase Wallet | `coinbase_wallet` | keyed |  | [COINBASE_WALLET.md](../app/assets/connections/docs/coinbase_wallet/COINBASE_WALLET.md) |
| Ledger | `ledger` | keyed |  | [LEDGER.md](../app/assets/connections/docs/ledger/LEDGER.md) |
| MetaMask | `metamask` | keyed |  | [METAMASK.md](../app/assets/connections/docs/metamask/METAMASK.md) |
| Phantom | `phantom` | keyed |  | [PHANTOM.md](../app/assets/connections/docs/phantom/PHANTOM.md) |
| Trust Wallet | `trust_wallet` | keyed |  | [TRUST_WALLET.md](../app/assets/connections/docs/trust_wallet/TRUST_WALLET.md) |

### Social — messaging

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Telegram | `telegram` | keyed |  | [TELEGRAM.md](../app/assets/connections/docs/telegram/TELEGRAM.md) |

### Social — communities/forums

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| DEV Community | `devto` | keyed |  | [DEVTO.md](../app/assets/connections/docs/devto/DEVTO.md) |
| Discord | `discord` | keyed |  | [DISCORD.md](../app/assets/connections/docs/discord/DISCORD.md) |
| Hacker News | `hackernews` | keyless |  | [HACKERNEWS.md](../app/assets/connections/docs/hackernews/HACKERNEWS.md) |
| Lemmy | `lemmy` | keyed |  | [LEMMY.md](../app/assets/connections/docs/lemmy/LEMMY.md) |
| Reddit | `reddit` | keyed |  | [REDDIT.md](../app/assets/connections/docs/reddit/REDDIT.md) |

### Social — networks

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Bluesky | `bluesky` | keyed |  | [BLUESKY.md](../app/assets/connections/docs/bluesky/BLUESKY.md) |
| Mastodon | `mastodon` | keyed |  | [MASTODON.md](../app/assets/connections/docs/mastodon/MASTODON.md) |
| X | `twitter` | keyed |  | [TWITTER.md](../app/assets/connections/docs/twitter/TWITTER.md) |

### Social — music

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Spotify | `spotify` | keyed |  | [SPOTIFY.md](../app/assets/connections/docs/spotify/SPOTIFY.md) |

### Social — video

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| YouTube | `youtube` | keyed |  | [YOUTUBE.md](../app/assets/connections/docs/youtube/YOUTUBE.md) |

### Social — fitness

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Strava | `strava` | keyed |  | — |

### Services — browser automation

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Anchor Browser | `anchor_browser` | keyed |  | — |
| Browser Use | `browser_use` | keyed |  | — |
| Browserbase | `browserbase` | keyed |  | — |
| Browserless | `browserless` | keyed |  | — |
| Steel | `steel` | keyed |  | — |

### Services — custom API

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Custom API | `custom_api` | keyed |  | — |

### Services — web scraping

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Apify | `apify` | keyed |  | — |
| Bright Data | `bright_data` | keyed |  | — |
| Firecrawl | `firecrawl` | keyed |  | — |

### Services — search

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Tavily | `tavily` | keyed |  | — |

### Services — weather/air quality

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Open-Meteo | `open_meteo` | keyless |  | — |
| OpenAQ | `openaq` | keyed |  | — |

### Services — geo

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Nominatim | `nominatim` | keyless |  | — |
| OpenSky Network | `opensky` | keyless |  | — |

### Services — knowledge

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Wikipedia | `wikipedia` | keyless |  | — |

### Services — news

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| The Guardian | `guardian` | keyed |  | — |

### Services — open data

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Data.gov | `data_gov` | keyed |  | — |
| FRED | `fred` | keyed |  | — |
| Frankfurter | `frankfurter` | keyless |  | — |
| NASA Open APIs | `nasa` | keyed |  | — |
| Nager.Date | `nager_date` | keyless |  | — |
| Public APIs | `public_apis` | keyless |  | [PUBLIC_APIS.md](../app/assets/connections/docs/public_apis/PUBLIC_APIS.md) |
| USGS Earthquake | `usgs_earthquake` | keyless |  | — |
| World Bank Indicators | `world_bank` | keyless |  | — |

41 of 92 venues currently have a per-venue markdown doc (`—` above marks the
rest). Undocumented venues still work — the catalog description + `notes` +
adapter header comment are read as a fallback — but the model writing widget
code against them has less to go on, so prioritize filling these in roughly by
how often a venue is actually connected.
