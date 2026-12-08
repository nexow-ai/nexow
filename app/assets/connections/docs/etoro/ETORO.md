# eToro (read-only, eToro public API)

A connection is the app's **public API key** (`x-api-key`) plus the account's
**user key** (`x-user-key`), for the **real** or the **demo** account. A user
key belongs to one of the two. **Read-only**: nothing can be opened, closed or
copied. Nexow's server attaches both keys and a fresh `x-request-id`.

## Surfaces (always pass `provider: 'etoro'`)

- `ctx.data.account({ provider: 'etoro' })` → `AccountSummary`, from the aggregated portfolio snapshot
- `ctx.data.positions({ provider: 'etoro' })` → one row per held asset (direct holdings; copy-trading money is in the totals only)
- `ctx.data.venueGet({ provider: 'etoro', path, params })` → raw eToro JSON from
  `/api/v1/trading/info/…`, `/api/v1/market-data/…` or `/api/v2/market-data/…`:
  - find an instrument: `{ path: '/api/v1/market-data/search', params: { fields: 'instrumentId,internalSymbolFull,displayname', internalSymbolFull: 'AAPL' } }` → `items[]`
  - names for ids: `{ path: '/api/v1/market-data/instruments', params: { instrumentIds: '1001,100000' } }` → `instrumentDisplayDatas[]`
  - live rates: `{ path: '/api/v1/market-data/instruments/rates', params: { instrumentIds: '1001' } }`
  - candles: `{ path: '/api/v1/market-data/instruments/1001/history/candles/desc/OneDay/100' }`.
    The interval is one of OneMinute, FiveMinutes, TenMinutes, FifteenMinutes,
    ThirtyMinutes, OneHour, FourHours, OneDay or OneWeek, and the count is at
    most 1000.
- ❌ `history()` / `subscribe()` throw. Chart from the candles path instead.

Rate limits are low and **shared**: about 60 requests/min for trading/info and
about 120/min for market data. Poll account data no more than every ~30 s, and
batch `instrumentIds`.

## Field semantics

| Field | Meaning |
| --- | --- |
| `account.currency` | the account currency (usually USD) |
| `account.balance` / `marginAvailable` | available cash |
| `account.nav` | total account value |
| `account.unrealizedPL` | current P/L across positions and copies |
| `account.marginUsed` | total used margin |
| `account.realizedPL` | always 0 (not in the snapshot) |
| `position.symbol` | eToro ticker (`symbolFull`), or `#<instrumentId>` if it cannot be named |
| `position.units` | net units |
| `position.averagePrice` | net average open rate (asset currency) |
| `position.unrealizedPL` | return in account currency |
| `position.marginUsed` | margin invested in account currency |
