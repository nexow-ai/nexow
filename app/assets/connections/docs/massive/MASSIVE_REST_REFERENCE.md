# Massive — REST read-surface reference (for ctx.data.venueGet)

Beyond the typed calls (candles via `history`, `optionsChain`, `economy`), Massive's
whole READ-ONLY surface is reachable with `ctx.data.venueGet({ provider: 'massive',
path, params })`, which returns Massive's raw parsed JSON. Every endpoint below is a
GET; the host attaches the user's key. List responses share the wrapper
`{ status, request_id, results: [...], next_url? }` and paginate via `limit` +
`next_url`; date/numeric filters accept `.gte`/`.gt`/`.lte`/`.lt` suffixes.
Full details per endpoint: https://massive.com/docs (REST section).

## News

`/v2/reference/news` — `ticker`, `published_utc` (+ range suffixes), `limit` (max
1000), `order`. Article: `{ title, description, article_url, published_utc,
tickers[], publisher: { name, logo_url }, insights[] (per-ticker sentiment +
reasoning), author }`.

## Snapshots (delayed/real-time per plan)

- `/v2/snapshot/locale/us/markets/stocks/tickers/{ticker}` — one stock:
  `{ ticker: { day, prevDay, min, lastTrade { p, s, t }, lastQuote { p, P, s, S },
  todaysChange, todaysChangePerc, fmv, updated } }` (bars use o/h/l/c/v/vw).
- `/v2/snapshot/locale/us/markets/stocks/tickers` — full market (filter with
  `tickers=AAPL,MSFT`).
- `/v2/snapshot/locale/us/markets/stocks/gainers` and `.../losers` — top movers,
  `include_otc` optional.
- Same shapes exist for forex/crypto under `/v2/snapshot/locale/global/markets/...`.
- `/v3/snapshot/options/{underlying}` — **option-chain snapshot**: one call returns,
  per contract, `{ day (o/h/l/c/v), last_trade, last_quote (bid/ask), greeks
  (delta/gamma/theta/vega), implied_volatility, open_interest, break_even_price,
  details }`. Filters: `expiration_date`, `contract_type`, `strike_price` (+ range
  suffixes); `limit` max 250, paginate via `next_url`. ALWAYS prefer this over N
  per-contract `history()` calls when pricing a chain — venue plans are
  rate-limited per minute.

## Last trade / last quote

- `/v2/last/trade/{ticker}` — `{ results: { p (price), s (size), t (ns), x } }`.
- `/v2/last/nbbo/{ticker}` — last stock quote (bid/ask).
- Crypto last trade: `/v1/last/crypto/{from}/{to}`; forex conversion:
  `/v1/conversion/{from}/{to}`.

## Reference / tickers

- `/v3/reference/tickers` — search the universe: `search`, `market`
  (stocks|crypto|fx|otc|indices), `type`, `active`, `limit` (max 1000). Row:
  `{ ticker, name, market, primary_exchange, currency_symbol, cik }`.
- `/v3/reference/tickers/{ticker}` — one ticker's overview (name, description,
  market cap, homepage, branding).
- `/v1/related-companies/{ticker}` — related tickers.
- `/v3/reference/options/contracts` — options chain listing (typed call
  `ctx.data.optionsChain` covers this — prefer it).

## Corporate actions

- `/stocks/v1/dividends` — `ticker`, `ex_dividend_date` (+ ranges), `frequency`,
  `distribution_type`, `limit` (max 5000). Row: `{ ticker, cash_amount, currency,
  ex_dividend_date, declaration_date, record_date, pay_date, frequency }`.
- `/stocks/v1/splits`, `/stocks/v1/ipos`, ticker events under the same family.

## Fundamentals (Advanced+ plans)

- `/stocks/financials/v1/balance-sheets` — `tickers`, `period_end` (+ ranges),
  `timeframe` (quarterly|annual), `fiscal_year`, `limit`. Row: `{ tickers[],
  period_end, filing_date, total_assets, total_liabilities, total_equity, ... }`.
- Same family: `/stocks/financials/v1/income-statements`,
  `/stocks/financials/v1/cash-flow`, plus ratios / float / short-interest /
  short-volume endpoints — see official docs for exact paths and fields.

## Market operations

- `/v1/marketstatus/now` — is the market open (per exchange/currency market).
- `/v1/marketstatus/upcoming` — upcoming holidays.

## Futures reference (aggregates are typed via `history` with `F:` symbols)

- `/futures/v1/products` — product directory (GC, ES, CL…).
- `/futures/v1/contracts` — listed contracts per product: `product_code`,
  `active`, `date`, `limit` (max 1000). Row: `{ ticker, product_code, name,
  active, first_trade_date, last_trade_date, settlement_date, days_to_maturity }`.
  Use this to find the front month, then chart it via `history({ symbol: 'F:' +
  ticker })`.
- `/futures/v1/schedules` — trading sessions.

## Partners & alternative data (plan add-ons)

Benzinga analyst ratings/earnings/guidance, ETF Global holdings/flows/analytics,
TMX corporate events, consumer-spending aggregates. Paths sit under `/benzinga/`,
`/etf-global/`, `/tmx/`, `/alternative/` — consult the official docs before use;
expect 403 when the user's plan lacks the add-on.

## Errors

HTTP 401 (bad key), 403 (endpoint not in the user's plan), 429 (rate limit) — all
surfaced as thrown errors with Massive's message. Some plan failures arrive as
HTTP 200 with `status: "ERROR"`; the adapter converts those to errors too. Render
the message: it usually says exactly which plan/entitlement is missing.
