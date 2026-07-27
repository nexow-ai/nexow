# Phantom (watch-only Solana wallet)

A connection is one **public Solana address** (base58) — paired from the Phantom
extension or pasted. **Watch-only by design**: no signing, no orders, no transfers;
data comes keyless from Jupiter public APIs (`lite-api.jup.ag`), browser-direct.
(Solana's own public RPC blocks many networks, so it is deliberately not used.)

## Surfaces (always pass `provider: 'phantom'`)

- `ctx.data.account({ provider: 'phantom' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'phantom' })` → `Position[]`
- ❌ `feed()` — **not available** for Phantom (no keyless Solana tx history); EVM
  wallet venues have it, Phantom does not.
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
| `position.units` | token amount held (uiAmount) |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding (its portfolio weight) |
| `position.side` | always `'long'` |

Positions are the **largest 50 by USD value**. SPL tokens Jupiter can name get their
ticker (`USDC`, `JUP`, …); unknown mints surface as a shortened mint (`Ab3f…9kQz`)
with price/value 0 rather than being hidden. Frozen token accounts (a scam-token
trait) are dropped. SOL is priced via the wrapped-SOL mint.

## Multiple wallets

Each address is its own connection. Target one with `connectionId`/`account` in any
call, or omit to use the default connection.
