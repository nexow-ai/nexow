# Provider capabilities — adding a new data shape

`MarketProvider` (`app/connections/providers/lib/types.ts`) is the one contract every
venue implements. Its **baseline** is candle market data:

```ts
fetchHistory(params, conn): Promise<Candle[]>
subscribe(params, conn, cb, onError?): () => void   // native WS where available, polling otherwise
```

Everything beyond candles is a **capability-scoped OPTIONAL method** that returns its
**own normalized shape** — never a Candle forced to stand in for something else. This
is the seam pattern to follow for every future asset class or transport
(SCALABILITY_BACKLOG #62). It is deliberately grown one real adapter at a time, not
speculatively.

## The pattern (what already exists)

Each optional method is present only on venues that support it, and its presence *is*
the capability flag:

| Capability      | Optional method(s)                                                   | Normalized shape            | Driven by      |
| --------------- | -------------------------------------------------------------------- | --------------------------- | -------------- |
| account         | `fetchAccount?`                                                      | `AccountSummary`            | OANDA/Alpaca   |
| positions       | `fetchPositions?`                                                    | `Position[]`                | OANDA/Alpaca   |
| trading         | `placeOrder?`, `closePosition?`                                      | `OrderResult`               | OANDA/Alpaca   |
| SQL database    | `query?`                                                            | `QueryResult` (columns/rows)| **ClickHouse** |
| spreadsheet     | `fetchSheet?` (+ `listSheetTabs?`)                                   | `SheetTable` (columns/rows) / `SheetTab[]` | **Google Sheets** |
| vector database | `vectorSearch?` (+ `vectorRetrieve?`/`vectorScroll?`/`vectorCount?`/`vectorUpsert?`/`vectorDelete?`/`listCollections?`/`getCollection?`) | `VectorPoint[]` / `DbScrollResult` / `CollectionInfo` | **Qdrant** |
| social feed     | `fetchFeed?`                                                         | `SocialPost[]`              | Telegram/X     |
| options chain   | `fetchOptionsChain?`                                                 | `OptionContract[]`          | **Massive**    |
| economic series | `fetchEconomic?`                                                     | `EconomicRow[]`             | **Massive**    |
| venue REST      | `restGet?` (raw read-only GET, long-tail escape hatch)               | venue's raw JSON            | **Massive**    |

All shapes live in `app/connections/contract.ts`. `query`/`vectorSearch` were added when
ClickHouse and Qdrant were actually wired — the interface was shaped by a real adapter,
which is why they fit cleanly rather than leaking into `Candle`. `fetchSheet` followed the
same rule when Google Sheets shipped: a spreadsheet returns the SAME `{columns, rows}`
table as `query`, but it has no query language, so reusing `query` would have meant
inventing a SQL dialect for it — the shape is shared, the ADDRESSING (file + tab + A1
range) is what needed its own seam.

### How a capability flows to the model and the runtime

Presence of the method is the single source of truth; three layers read it:

1. **Capability flags** — `useConnections.ts` derives `{ data, account, trading, query,
   vector, sheet }` from method presence (`!!p.query`, `!!p.vectorSearch`,
   `!!p.fetchSheet`, `!!p.placeOrder`, `!!p.fetchAccount`). A `query`/`vector`/`sheet`
   venue is a **database**, so it drops the candle `data` flag
   (`data: !p.query && !p.vectorSearch && !p.fetchSheet && …`) — the card never tells the
   model to chart a database.
2. **Codegen capability card** — `widgetPrompt.ts` turns those flags into the venue's
   `can:` line (`data`, `account`, `trading`, `query (SQL)`, `spreadsheet
   (ctx.data.sheet)`, `vector search`). The model is instructed to call only what a
   venue's card lists.
3. **Runtime bridge** — `useWidgetBridge.ts` rejects a `ctx.data.*` call to a venue whose
   provider lacks the backing method, so an over-eager generation fails safe with a
   "connect a … venue" message instead of a broken call.

## Adding the next data shape (the rule)

When you wire the **first** venue whose data cannot be a `Candle` (quotes/tick, order
book, options chain, fundamentals, news, …):

1. **Add the normalized shape** to `app/connections/contract.ts` (e.g. `Quote`,
   `OrderBook`, `OptionsChain`). Do not overload `Candle`.
2. **Add an optional method** to `MarketProvider` returning that shape
   (e.g. `fetchQuote?(params, conn): Promise<Quote>`, `subscribeQuote?`,
   `fetchOrderBook?`). Optional = capability-scoped: absent on venues that don't have it.
3. **Derive a capability flag** from its presence in `useConnectors.ts`, and decide
   whether it coexists with candle `data` (a quote feed usually does; a database does
   not).
4. **Surface it in the card** (`widgetPrompt.ts` `can:` line) and add the matching
   `ctx.data.*` entry + a short "how to use" note, gated on the card so the model only
   calls it where present.
5. **Wire the bridge** (`useWidgetBridge.ts`) to route `ctx.data.<newShape>()` to the
   method and reject it where the capability is absent.
6. **Classify it for published endpoints** — `app/widgets/dataSignature.ts` is exhaustive
   over `WidgetDataApi`, so the new method must land in `PUBLISHABLE_DATA_METHODS` or
   `BLOCKED_DATA_METHODS` (with its scalar/opaque param split) before the app compiles. A
   publishable one also needs a case in `server/utils/widgetDataFeed.ts` and a migration
   widening `widget_data_endpoints_method_check` — the SQL half of the same whitelist.
7. **Test the mapping** through the public method with `$fetch` mocked (the map* helpers
   are intentionally not exported — drive them via `PROVIDERS`), mirroring
   `test/utils/providerRouting.test.ts`.

## Deliberately NOT seamed yet

`fetchQuote`/`subscribeQuote`, `fetchOrderBook`, and
`fetchFundamentals` are **not** added, on purpose. (`fetchOptionsChain` WAS seamed
when Massive — ex Polygon.io — shipped its options-reference adapter, following
exactly this process.) Every venue that would need them is
still `status: 'coming_soon'` in the catalog (browsable ahead of an adapter). Adding
them now would be speculative interface surface with no adapter to validate the shape;
per #62 the seam should be introduced by the first real non-candle venue that ships, so
the contract is shaped by a concrete API rather than a guess. The catalog advertising an
asset class (`fixed_income`, `options`, `prediction_markets`, …) is not a signal to add
the seam — a wired adapter is.
