# Phantom (watch-only Solana wallet)

A connection is one **public Solana address** (base58) — paired from the Phantom
extension or pasted. **Watch-only by design**: no signing, no orders, no transfers;
data comes keyless from Jupiter public APIs (`lite-api.jup.ag`), browser-direct.
(Solana's own public RPC is used ONLY for the best-effort feed below — it blocks
many networks, so balances never depend on it.)

## Surfaces (always pass `provider: 'phantom'`)

- `ctx.data.account({ provider: 'phantom' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'phantom' })` → `Position[]`
- `ctx.data.feed({ provider: 'phantom', limit: 25 })` → recent transaction signatures,
  **best-effort**: Solana's public RPC rate-limits and blocks some networks, and the
  feed silently returns `[]` when blocked — always render an empty state. Items carry
  no amounts (memo or a generic line + a Solscan link), unlike the EVM wallet feeds.
- ❌ `history()` / `subscribe()` **throw** — a wallet is not a candle source. Chart
  a held asset via a market venue instead (e.g. `provider: 'binance'`, symbol `SOLUSDT`).

## Field semantics — READ CAREFULLY

On-chain data has **no cost basis**, so the fields are repurposed honestly:

| Field | Meaning here |
| --- | --- |
| `account.currency` | always `'USD'` |
| `account.balance` | USD value of **SOL only** |
| `account.nav` | USD value of the **whole portfolio** (SOL + priced SPL tokens) |
| `account.unrealizedPL` / `realizedPL` | **always 0** — never render as "break-even"; omit P/L UI |
| `account.marginUsed` / `marginAvailable` | **always 0** |
| `account.openPositionCount` / `openTradeCount` | both the holdings count (identical) |
| `position.units` | token amount held (uiAmount) |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding (its portfolio weight) |
| `position.side` | always `'long'` |

Positions are the **largest 50 by USD value**. SPL tokens Jupiter can name get their
ticker (`USDC`, `JUP`, …); unknown mints surface as a shortened mint (`Ab3f…9kQz`)
with price/value 0 rather than being hidden — though since they sort last, a heavily
dusted wallet can still lose them to the 50-row cap. Frozen token accounts (a
scam-token trait) and zero balances are dropped. SOL is priced via the wrapped-SOL
mint; if Jupiter's price lookup fails the holdings still return, just unpriced
(price/`usd` 0, so `nav` under-reports) — treat a 0 `nav` with non-empty positions
as "prices unavailable", not "empty wallet".

## Multiple wallets

Each address is its own connection. Target one with `connectionId`/`account` in any
call, or omit to use the default connection.
