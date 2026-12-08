# Looker, Revolut Business, Bloomberg, Morningstar, Fidelity and TradingView

All read-only. The keyed ones go through the services proxy, which attaches the user's
credentials server-side, does every token exchange and refuses anything that writes.
None of them has candles: use `ctx.data.venueGet({ provider, path, params })` (Fidelity
also answers `ctx.data.account()` / `positions()`), never `history()` / `subscribe()`.

## Looker (`looker`)

Instance URL (`*.cloud.looker.com`, `*.looker.com` or `*.looker.app`) plus an API key's
client ID and secret; the proxy logs in to `/api/4.0/login` and caches the token.

```js
const me = await ctx.data.venueGet({ provider: 'looker', path: '/api/4.0/user' })
const rows = await ctx.data.venueGet({ provider: 'looker', path: '/api/4.0/looks/42/run/json', params: { limit: 500 } })
const inline = await ctx.data.venueGet({
  provider: 'looker',
  path: '/api/4.0/queries/run/json',
  params: { body: JSON.stringify({ model: 'ecommerce', view: 'orders', fields: ['orders.created_date', 'orders.count'], filters: { 'orders.created_date': '30 days' }, sorts: ['orders.created_date'], limit: '500' }) }
})
```

GET anything under `/api/4.0/` (dashboards, looks, folders, lookml_models,
`queries/<id>/run/json`). The only POST is an inline query run, whose body may hold only
query fields (`model`, `view`, `fields`, `filters`, `sorts`, `limit`, `pivots`, …).

## Revolut Business (`revolut`)

The Business API needs a one-time setup in the Revolut Business web app: upload the public
certificate of a key pair (Settings › APIs › Business API), set an OAuth redirect URI,
approve the consent and exchange the code for a refresh token. The connection keeps the
client ID, the PEM private key, that refresh token and the redirect URI's domain (the JWT
issuer); the proxy signs a fresh client assertion and refreshes the 40-minute access
token itself.

```js
const accounts = await ctx.data.venueGet({ provider: 'revolut', path: '/api/1.0/accounts' })
// [{ id, name, balance, currency, state, public }]
const txs = await ctx.data.venueGet({ provider: 'revolut', path: '/api/1.0/transactions', params: { from: '2026-11-01', count: 200 } })
// [{ id, type, state, created_at, legs: [{ amount, currency, description, balance }] }]
const rate = await ctx.data.venueGet({ provider: 'revolut', path: '/api/1.0/rate', params: { from: 'EUR', to: 'USD', amount: 100 } })
```

Also `/api/1.0/accounts/<id>/bank-details`, `/api/1.0/counterparties`, `/api/1.0/expenses`,
`/api/1.0/cards`, `/api/1.0/team-members`. Payments, transfers and exchanges are refused.

## Bloomberg Data License (`bloomberg`)

The client ID and hex secret of a Data License credential file. Every call carries a fresh
HS256 JWT (Bloomberg's BEAP scheme). Responses are JSON-LD.

```js
const catalogs = await ctx.data.venueGet({ provider: 'bloomberg', path: '/eap/catalogs/' })
const account = catalogs.contains.find((c) => c.subscriptionType === 'scheduled')
const responses = await ctx.data.venueGet({ provider: 'bloomberg', path: `/eap/catalogs/${account.identifier}/responses/` })
```

GET only (`/eap/…`): catalogs, datasets, requests, responses and delivered content. Creating
requests (billed per field × security) is not available.

## Morningstar (`morningstar`)

The API user name and password of a Morningstar API account. The proxy buys a Bearer token
at `/token/oauth`; every GET on `www.us-api.morningstar.com` then carries it. Paths and
view ids depend on the licence (Enterprise Components data views, Direct Web Services):
take them from the user's Morningstar developer documentation.

```js
const data = await ctx.data.venueGet({
  provider: 'morningstar',
  path: '/ecint/v1/securities/F0GBR04S23',
  params: { viewid: 'snapshot', idtype: 'msid', languageId: 'en-GB', currencyId: 'USD', responseViewFormat: 'json' }
})
```

## Fidelity (`fidelity`)

Fidelity has no public API. The connection is a Fidelity Item of the user's own Plaid app
(Plaid client ID, secret, environment and that Item's access token); `validate` refuses an
Item linked to another institution.

```js
const positions = await ctx.data.positions({ provider: 'fidelity' })
// [{ symbol, units, averagePrice (cost basis ÷ units), unrealizedPL, marginUsed (market value) }]
const account = await ctx.data.account({ provider: 'fidelity' })
// nav = investment accounts' current balance, balance = cash, unrealizedPL summed
const raw = await ctx.data.venueGet({ provider: 'fidelity', path: '/investments/transactions/get', params: { body: JSON.stringify({ start_date: '2026-11-01', end_date: '2026-11-30' }) } })
```

## TradingView (`tradingview`)

TradingView has no data API; it offers free embeddable widgets (TradingView-branded). Build
the iframe URL the way its embed script does and show it with `ctx.embed.web(url)`:

```js
const config = { symbol: 'NASDAQ:AAPL', interval: 'D', theme: 'dark', style: '1', timezone: 'Etc/UTC', autosize: true, allow_symbol_change: true }
const url = `https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=en#${encodeURIComponent(JSON.stringify(config))}`
ctx.embed.web(url)
```

Widgets: `advanced-chart`, `symbol-overview`, `mini-symbol-overview`, `symbol-info`,
`technical-analysis`, `ticker-tape`, `tickers`, `market-overview`, `market-quotes`,
`screener`, `stock-heatmap`, `crypto-coins-heatmap`, `forex-cross-rates`, `forex-heat-map`,
`events` (economic calendar), `timeline` (news), `financials`, `company-profile`. Symbols
are `EXCHANGE:TICKER` as on tradingview.com. The widget is display-only: no prices come
back to the widget's code, so take numbers from a data connector. Keep its attribution.
