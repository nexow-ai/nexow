# Connectors (venues) — index

Nexow calls a "connector" (also "connection" or "venue") any external broker,
exchange, database, spreadsheet, wallet, social platform, or service that a
widget can pull data from or act on. 161 venues are catalogued as of 2026-08-11 —
95 `available` (a real adapter exists, so they can be connected) and 66
`coming_soon` (browsable in the catalog, no adapter yet). **All 95 connectable
venues have a per-venue reference doc.** This page is the map: where the code
lives, where each layer of documentation lives, and the full venue list with
doc status. It complements, not replaces, two deeper docs:

- **[provider-capabilities.md](./provider-capabilities.md)** — the adapter
  contract (`MarketProvider`), the capability-scoped-optional-method pattern,
  and how to add a new normalized data shape.
- **[browser-direct-connectors.md](./browser-direct-connectors.md)** — the
  opt-in CORS-direct path, its security model, and the per-venue CORS matrix.

See also [architecture.md § 13 Connector data flow](./architecture.md#13-connector-data-flow)
for the widget → bridge → adapter → (direct or proxy) → venue diagram.

## API connectors (364 official REST APIs, 2026-12-10)

Most of the catalog (565 venues in all) is the **API connectors**: one official REST
API per venue, declared as DATA in `app/assets/connections/api_connectors.json` rather
than one adapter file each. 160 are keyless public APIs (Wiktionary, OpenAlex, TfL,
PokéAPI…), 204 are the user's own tools read with their key (Pipedrive, Zendesk, Holded,
Vercel…). Every one is **read-only**. One entry feeds five places:

| What | Where |
|---|---|
| The definition (actions, params, auth, allowed paths) | `app/assets/connections/api_connectors.json` |
| The browser adapters (open-data for keyless, services proxy for keyed) | `app/connections/providers/apiConnectors.ts` + the generated `apiConnectorIndex.ts` |
| The proxy spec: host, credential placement, GET prefixes, read-only POSTs | `server/utils/apiConnectorSpecs.ts` (merged into `SERVICE_REST`) |
| The catalog row (type, logo, links, connect form) | `connections_venues.json` |
| The model's reference doc (endpoints, calls, a live response sample) | `docs/<id>/<ID>.md` |

Keyless ones are read with `ctx.data.http({ url })`; keyed ones with
`ctx.data.venueGet({ provider, path, params })`, `{account}` in a path being filled
server-side with the connection's account (subdomain, store hash…). Provider types:
`finance_data`, `sports_data`, `travel_data`, `science_data`, `health_data`,
`entertainment`, `culture_data`, `language_service`, `jobs_service`, `company_data`,
`developer_tools` (capability `open_data`) and `commerce_service`, `accounting_service`,
`crm_service`, `marketing_service`, `content_service`, `communication_service`,
`project_management`, `hr_service`, `cloud_service`, `ai_service` (capability `work_apps`).

Checks: `test/utils/apiConnectors.test.ts` (the five places agree, every one has a logo,
official site and doc), `test/server/apiConnectorSpecs.test.ts` (the credential can't
be swapped or redirected, nothing but the listed reads is reachable) and
`test/live/live-apiConnectors.test.ts` (every keyless action answers through the real
open-HTTP proxy). The tables below predate them and list the hand-written adapters.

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
    ├── <venue-id>.ts           — one file per ADAPTER (96), kebab-case venue id (oanda.ts, alpha-vantage.ts, …)
    └── lib/                    — shared machinery (types.ts, registry.ts, direct.ts, evmWallet.ts, wallet.ts, …)
```

**Server side**, mirroring 1:1 by venue id: `server/api/connections/<venue-id>.post.ts`
— the Nitro proxy each adapter falls back to (and the only path for keyed/secret
calls). Shared server utils: `server/utils/cloudConnections.ts`, `server/utils/connectionDocs.ts`.

**UI layer:** `app/components/connections/{ConnectionsCatalog.vue, ConnectionsPanel.vue, VenueDetail.vue}`,
composables in `app/composables/connections/{useConnections.ts, useConnectionsPanel.ts, useConnectionDirect.ts}`.

**Data:** `app/assets/connections/connections_venues.json` — the static venue
metadata for all 161 catalogued venues (name, notes, region, asset classes,
`docs: string[]`, links, auth fields). `app/connections/connectionCatalog.ts`
merges this with the executable `PROVIDERS` registry to derive what the catalog
UI actually shows — a venue is truly `available` only when it appears in BOTH,
which is why the catalog carries more entries than there are adapter files.

**Naming convention:** file name = kebab-case venue id; the exported object is
camelCase; it's registered into `PROVIDERS: Record<string, MarketProvider>` in
`app/connections/providers/lib/registry.ts`. A handful of catalog ids differ
from the export name via an explicit registry key (`lmax_digital: lmaxDigital`,
`polygon_io: massive` — a legacy alias kept for connections stored before the
Polygon.io → Massive rebrand; it is a registry key ONLY, with no catalog row of
its own, so the rebranded venue appears exactly once).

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
| Charles Schwab | `charles_schwab` | keyed | Y | [CHARLES_SCHWAB.md](../app/assets/connections/docs/charles_schwab/CHARLES_SCHWAB.md) |
| FXCM | `fxcm` | keyed | Y | [FXCM.md](../app/assets/connections/docs/fxcm/FXCM.md) |
| Interactive Brokers | `interactive_brokers` | keyed | Y | [INTERACTIVE_BROKERS.md](../app/assets/connections/docs/interactive-brokers/INTERACTIVE_BROKERS.md) |
| OANDA | `oanda` | keyed | Y | [OANDA.md](../app/assets/connections/docs/oanda/OANDA.md) |
| Rithmic | `rithmic` | keyed | Y | [RITHMIC.md](../app/assets/connections/docs/rithmic/RITHMIC.md) |
| Robinhood | `robinhood` | keyed | Y | [ROBINHOOD.md](../app/assets/connections/docs/robinhood/ROBINHOOD.md) |
| Saxo Bank | `saxo_bank` | keyed | Y | [SAXO_BANK.md](../app/assets/connections/docs/saxo_bank/SAXO_BANK.md) |
| tastytrade | `tastytrade` | keyed | Y | [TASTYTRADE.md](../app/assets/connections/docs/tastytrade/TASTYTRADE.md) |
| TradeStation | `tradestation` | keyed | Y | [TRADESTATION.md](../app/assets/connections/docs/tradestation/TRADESTATION.md) |
| Tradovate | `tradovate` | keyed | Y | [TRADOVATE.md](../app/assets/connections/docs/tradovate/TRADOVATE.md) |

*Coming soon (browsable, no adapter yet): `etoro`, `fidelity`, `tradier`*

### Exchanges (crypto)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Binance | `binance` | keyed | Y | [BINANCE.md](../app/assets/connections/docs/binance/BINANCE.md) |
| BitMEX | `bitmex` | keyed | Y | [BITMEX.md](../app/assets/connections/docs/bitmex/BITMEX.md) |
| Bybit | `bybit` | keyed | Y | [BYBIT.md](../app/assets/connections/docs/bybit/BYBIT.md) |
| Coinbase | `coinbase` | keyed | Y | [COINBASE.md](../app/assets/connections/docs/coinbase/COINBASE.md) |
| Deribit | `deribit` | keyed | Y | [DERIBIT.md](../app/assets/connections/docs/deribit/DERIBIT.md) |
| Kraken | `kraken` | keyed | Y | [KRAKEN.md](../app/assets/connections/docs/kraken/KRAKEN.md), [KRAKEN_FUTURES.md](../app/assets/connections/docs/kraken/futures/KRAKEN_FUTURES.md) |
| KuCoin | `kucoin` | keyed | Y | [KUCOIN.md](../app/assets/connections/docs/kucoin/KUCOIN.md) |
| LMAX Digital | `lmax_digital` | keyed | Y | [LMAX_DIGITAL.md](../app/assets/connections/docs/lmax-digital/LMAX_DIGITAL.md) |
| LMAX Exchange | `lmax` | keyed | Y | [LMAX.md](../app/assets/connections/docs/lmax/LMAX.md) |
| OKX | `okx` | keyed | Y | [OKX.md](../app/assets/connections/docs/okx/OKX.md) |

### Prediction exchanges

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Kalshi | `kalshi` | keyed | Y | [KALSHI.md](../app/assets/connections/docs/kalshi/KALSHI.md) |
| PredictIt | `predictit` | keyless |  | [PREDICTIT.md](../app/assets/connections/docs/predictit/PREDICTIT.md) |

### Market data providers

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Alpha Vantage | `alpha_vantage` | keyed |  | [ALPHA_VANTAGE.md](../app/assets/connections/docs/alpha-vantage/ALPHA_VANTAGE.md) |
| Databento | `databento` | keyed |  | [DATABENTO.md](../app/assets/connections/docs/databento/DATABENTO.md) |
| EODHD | `eodhd` | keyed |  | [EODHD.md](../app/assets/connections/docs/eodhd/EODHD.md) |
| Finnhub | `finnhub` | keyed |  | [FINNHUB.md](../app/assets/connections/docs/finnhub/FINNHUB.md) |
| Intrinio | `intrinio` | keyed |  | [INTRINIO.md](../app/assets/connections/docs/intrinio/INTRINIO.md) |
| IQFeed (DTN) | `iqfeed` | keyed |  | [IQFEED.md](../app/assets/connections/docs/iqfeed/IQFEED.md) |
| Massive (ex Polygon.io) | `massive` | keyed |  | [MASSIVE.md](../app/assets/connections/docs/massive/MASSIVE.md) |
| Trading Economics | `trading_economics` | keyed |  | [TRADING-ECONOMICS.md](../app/assets/connections/docs/trading-economics/TRADING-ECONOMICS.md) |
| Twelve Data | `twelve_data` | keyed |  | [TWELVE_DATA.md](../app/assets/connections/docs/twelve_data/TWELVE_DATA.md) |

*Coming soon (browsable, no adapter yet): `bloomberg`, `morningstar`, `tradingview`*

### DEXes (on-chain)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Curve Finance | `curve_finance` | keyless |  | [CURVE_FINANCE.md](../app/assets/connections/docs/curve_finance/CURVE_FINANCE.md) |
| Hyperliquid | `hyperliquid` | keyed |  | [HYPERLIQUID.md](../app/assets/connections/docs/hyperliquid/HYPERLIQUID.md) |
| Jupiter | `jupiter` | keyed |  | [JUPITER.md](../app/assets/connections/docs/jupiter/JUPITER.md) |
| PancakeSwap | `pancakeswap` | keyless |  | [PANCAKESWAP.md](../app/assets/connections/docs/pancakeswap/PANCAKESWAP.md) |
| Polymarket | `polymarket` | keyed |  | [POLYMARKET.md](../app/assets/connections/docs/polymarket/POLYMARKET.md) |

*Coming soon (browsable, no adapter yet): `uniswap`*

### Aggregators

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| CCXT | `ccxt` | keyed |  | [CCXT.md](../app/assets/connections/docs/ccxt/CCXT.md) |
| Dome | `dome` | keyed |  | [DOME.md](../app/assets/connections/docs/dome/DOME.md) |

### Databases (and spreadsheets)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| BigQuery | `bigquery` | keyed |  | [BIGQUERY.md](../app/assets/connections/docs/bigquery/BIGQUERY.md) |
| ClickHouse | `clickhouse` | keyed |  | [CLICKHOUSE.md](../app/assets/connections/docs/clickhouse/CLICKHOUSE.md) |
| Google Sheets | `google_sheets` | keyed |  | [GOOGLE_SHEETS.md](../app/assets/connections/docs/google_sheets/GOOGLE_SHEETS.md) |
| Milvus | `milvus` | keyed |  | [MILVUS.md](../app/assets/connections/docs/milvus/MILVUS.md) |
| MongoDB | `mongodb` | keyed |  | [MONGODB.md](../app/assets/connections/docs/mongodb/MONGODB.md) |
| MySQL | `mysql` | keyed |  | [MYSQL.md](../app/assets/connections/docs/mysql/MYSQL.md) |
| Pinecone | `pinecone` | keyed |  | [PINECONE.md](../app/assets/connections/docs/pinecone/PINECONE.md) |
| PostgreSQL | `postgres` | keyed |  | [POSTGRES.md](../app/assets/connections/docs/postgres/POSTGRES.md) |
| Qdrant | `qdrant` | keyed |  | [QDRANT.md](../app/assets/connections/docs/qdrant/QDRANT.md) |
| Snowflake | `snowflake` | keyed |  | [SNOWFLAKE.md](../app/assets/connections/docs/snowflake/SNOWFLAKE.md) |
| Weaviate | `weaviate` | keyed |  | [WEAVIATE.md](../app/assets/connections/docs/weaviate/WEAVIATE.md) |

*Coming soon (browsable, no adapter yet): `databricks`, `redshift`*

### Wallets (watch-only)

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Coinbase Wallet | `coinbase_wallet` | keyed |  | [COINBASE_WALLET.md](../app/assets/connections/docs/coinbase_wallet/COINBASE_WALLET.md) |
| Ledger | `ledger` | keyed |  | [LEDGER.md](../app/assets/connections/docs/ledger/LEDGER.md) |
| MetaMask | `metamask` | keyed |  | [METAMASK.md](../app/assets/connections/docs/metamask/METAMASK.md) |
| Phantom | `phantom` | keyed |  | [PHANTOM.md](../app/assets/connections/docs/phantom/PHANTOM.md) |
| Trust Wallet | `trust_wallet` | keyed |  | [TRUST_WALLET.md](../app/assets/connections/docs/trust_wallet/TRUST_WALLET.md) |

*Coming soon (browsable, no adapter yet): `argent`, `backpack`, `bitget_wallet`, `exodus`, `keplr`, `rabby`, `rainbow`, `safe`, `solflare`, `trezor`*

### Social — messaging

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Telegram | `telegram` | keyed |  | [TELEGRAM.md](../app/assets/connections/docs/telegram/TELEGRAM.md) |
| WhatsApp | `whatsapp` | Fast (QR link) |  | [WHATSAPP.md](../app/assets/connections/docs/whatsapp/WHATSAPP.md) |
| Gmail | `gmail` | Fast (Google OAuth) |  | [GMAIL.md](../app/assets/connections/docs/gmail/GMAIL.md) |

*Coming soon (browsable, no adapter yet): `slack`*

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
| Strava | `strava` | keyed |  | [STRAVA.md](../app/assets/connections/docs/strava/STRAVA.md) |

### Services — browser automation

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Google Calendar | `google_calendar` | Fast (Google OAuth) |  | [GOOGLE_CALENDAR.md](../app/assets/connections/docs/google_calendar/GOOGLE_CALENDAR.md) |
| Anchor Browser | `anchor_browser` | keyed |  | [ANCHOR_BROWSER.md](../app/assets/connections/docs/anchor_browser/ANCHOR_BROWSER.md) |
| Browser Use | `browser_use` | keyed |  | [BROWSER_USE.md](../app/assets/connections/docs/browser_use/BROWSER_USE.md) |
| Browserbase | `browserbase` | keyed |  | [BROWSERBASE.md](../app/assets/connections/docs/browserbase/BROWSERBASE.md) |
| Browserless | `browserless` | keyed |  | [BROWSERLESS.md](../app/assets/connections/docs/browserless/BROWSERLESS.md) |
| Steel | `steel` | keyed |  | [STEEL.md](../app/assets/connections/docs/steel/STEEL.md) |

### Services — custom API

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Custom API | `custom_api` | keyed |  | [CUSTOM_API.md](../app/assets/connections/docs/custom_api/CUSTOM_API.md) |

### Services — web scraping

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Apify | `apify` | keyed |  | [APIFY.md](../app/assets/connections/docs/apify/APIFY.md) |
| Bright Data | `bright_data` | keyed |  | [BRIGHT_DATA.md](../app/assets/connections/docs/bright_data/BRIGHT_DATA.md) |
| Firecrawl | `firecrawl` | keyed |  | [FIRECRAWL.md](../app/assets/connections/docs/firecrawl/FIRECRAWL.md) |

### Services — search

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Tavily | `tavily` | keyed |  | [TAVILY.md](../app/assets/connections/docs/tavily/TAVILY.md) |

### Services — weather/air quality

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Open-Meteo | `open_meteo` | keyless |  | [OPEN_METEO.md](../app/assets/connections/docs/open_meteo/OPEN_METEO.md) |
| OpenAQ | `openaq` | keyed |  | [OPENAQ.md](../app/assets/connections/docs/openaq/OPENAQ.md) |

### Services — geo

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Nominatim | `nominatim` | keyless |  | [NOMINATIM.md](../app/assets/connections/docs/nominatim/NOMINATIM.md) |
| OpenSky Network | `opensky` | keyless |  | [OPENSKY.md](../app/assets/connections/docs/opensky/OPENSKY.md) |
| Overpass (OpenStreetMap) | `overpass` | keyless |  | [OVERPASS.md](../app/assets/connections/docs/overpass/OVERPASS.md) |

### Services — knowledge

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| Wikidata | `wikidata` | keyless |  | [WIKIDATA.md](../app/assets/connections/docs/wikidata/WIKIDATA.md) |
| Wikipedia | `wikipedia` | keyless |  | [WIKIPEDIA.md](../app/assets/connections/docs/wikipedia/WIKIPEDIA.md) |

*Coming soon (browsable, no adapter yet): `linear`, `notion`*

### Services — news

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| GDELT | `gdelt` | keyless |  | [GDELT.md](../app/assets/connections/docs/gdelt/GDELT.md) |
| The Guardian | `guardian` | keyed |  | [GUARDIAN.md](../app/assets/connections/docs/guardian/GUARDIAN.md) |

*Coming soon (browsable, no adapter yet): `afp`, `africanews`, `al_ahram`, `al_jazeera`, `ap_news`, `bbc`, `clarin`, `cnn`, `daily_nation`, `deutsche_welle`, `el_pais`, `el_tiempo`, `emol`, `financial_times`, `folha`, `france24`, `g1`, `la_nacion`, `le_monde`, `mail_guardian`, `news24`, `nhk`, `nytimes`, `premium_times`, `punch`, `reforma`, `reuters`, `scmp`, `times_of_india`*

### Services — open data

| Venue | id | Auth | Trading | Doc |
|---|---|---|---|---|
| ACLED | `acled` | keyed |  | [ACLED.md](../app/assets/connections/docs/acled/ACLED.md) |
| Data.gov | `data_gov` | keyed |  | [DATA_GOV.md](../app/assets/connections/docs/data_gov/DATA_GOV.md) |
| Frankfurter | `frankfurter` | keyless |  | [FRANKFURTER.md](../app/assets/connections/docs/frankfurter/FRANKFURTER.md) |
| FRED | `fred` | keyed |  | [FRED.md](../app/assets/connections/docs/fred/FRED.md) |
| Nager.Date | `nager_date` | keyless |  | [NAGER_DATE.md](../app/assets/connections/docs/nager_date/NAGER_DATE.md) |
| NASA Open APIs | `nasa` | keyed |  | [NASA.md](../app/assets/connections/docs/nasa/NASA.md) |
| Public APIs | `public_apis` | keyless |  | [PUBLIC_APIS.md](../app/assets/connections/docs/public_apis/PUBLIC_APIS.md) |
| USGS Earthquake | `usgs_earthquake` | keyless |  | [USGS_EARTHQUAKE.md](../app/assets/connections/docs/usgs_earthquake/USGS_EARTHQUAKE.md) |
| World Bank Indicators | `world_bank` | keyless |  | [WORLD_BANK.md](../app/assets/connections/docs/world_bank/WORLD_BANK.md) |

### Services — observability

*Coming soon (browsable, no adapter yet): `datadog`, `grafana`, `pagerduty`, `prometheus`, `sentry`*

### db:analytics

*Coming soon (browsable, no adapter yet): `amplitude`, `looker`, `metabase`, `posthog`*

### market:payments

*Coming soon (browsable, no adapter yet): `adyen`, `paypal`, `plaid`, `revolut`, `stripe`, `wise`*

Every venue with a shipped adapter has a per-venue markdown doc. The
`coming_soon` venues listed above deliberately have none: with no entry in
`PROVIDERS` they can never be connected, so `get_venue_doc` can never fire for
them and a doc written now could only describe an integration that doesn't
exist. Write the doc with the adapter, not before — the same adapter-first rule
[provider-capabilities.md](./provider-capabilities.md) applies to capability
seams.

Keep this table in sync when a doc is added or a venue's status changes: update
the `docs: string[]` entry in `connections_venues.json` and regenerate.
