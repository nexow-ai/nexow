# Tradier (read-only broker: US stocks and options)

A connection is one Tradier **access token**, either **live** or **sandbox**
(paper trading; it uses a separate sandbox token). It holds one or more
accounts, and the user picks one. **Read-only**: no order can be placed,
changed or cancelled. Nexow's server attaches the token.

## Surfaces (always pass `provider: 'tradier'`)

- `ctx.data.account({ provider: 'tradier' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'tradier' })` → `Position[]`
- `ctx.data.venueGet({ provider: 'tradier', path, params })` → raw Tradier JSON from
  `/v1/markets/…` (and `/v1/accounts/<id>/…` reads):
  - quotes: `{ path: '/v1/markets/quotes', params: { symbols: 'AAPL,SPY', greeks: false } }` → `quotes.quote`
  - daily history: `{ path: '/v1/markets/history', params: { symbol: 'AAPL', interval: 'daily', start: '2026-01-01', end: '2026-06-30' } }` → `history.day[]`
  - intraday: `{ path: '/v1/markets/timesales', params: { symbol: 'AAPL', interval: '5min', start: '2026-06-01 09:30', end: '2026-06-01 16:00' } }`
  - options: `/v1/markets/options/expirations` (`{ symbol }`), `/v1/markets/options/chains` (`{ symbol, expiration, greeks: true }`)
- ❌ `history()` / `subscribe()` throw. Chart from `/v1/markets/history` instead.

Tradier returns **one** item as an object and **several** as an array (and an
empty list as the string `"null"`). Always normalize with
`[].concat(x ?? [])` before mapping.

## Field semantics

| Field | Meaning |
| --- | --- |
| `account.balance` | total cash |
| `account.nav` | total equity |
| `account.unrealizedPL` / `realizedPL` | Tradier's open P/L / closed P/L (today) |
| `account.marginAvailable` | stock buying power (margin/PDT) or cash available (cash accounts) |
| `account.marginUsed` | always 0 (not reported) |
| `position.units` | signed quantity (shorts are negative); option quantities are contracts |
| `position.averagePrice` | cost basis per share (per underlying share for options) |
| `position.unrealizedPL` | value at the latest quote minus cost basis. Without a quote it is valued at cost (P/L 0) |
| `position.marginUsed` | absolute market value |
