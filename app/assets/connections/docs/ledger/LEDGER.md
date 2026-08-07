# Ledger (watch-only EVM wallet, paste-an-address)

A connection is one **public EVM address** (`0x…`) of a Ledger account plus a
**network** — always pasted (a hardware wallet has no browser extension to pair
with; the device and its keys never touch Nexow). **Watch-only by design**: no
signing, no orders, no transfers; data comes keyless from Blockscout public APIs.

Networks: `all` (aggregate every supported chain), or one of `ethereum` (default),
`base`, `arbitrum`, `optimism`, `polygon`, `gnosis`, `zksync`. With `all`, a chain
whose Blockscout instance is down is skipped **silently** (only a total failure
throws), so the aggregate can be partial.

## Surfaces (always pass `provider: 'ledger'`)

- `ctx.data.account({ provider: 'ledger' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'ledger' })` → `Position[]`
- `ctx.data.feed({ provider: 'ledger', limit: 25 })` → recent transactions
- ❌ `history()` / `subscribe()` **throw** — chart held assets via a market venue.

## Field semantics — READ CAREFULLY

Identical to the other EVM wallet venues; on-chain data has **no cost basis**:

| Field | Meaning here |
| --- | --- |
| `account.balance` | USD value of the **single largest native-coin row**. With network `all` this is **not** summed across chains: same-symbol ETH merges, but POL and xDAI stay separate rows and only the biggest is reported. Use `nav` for the total |
| `account.nav` | USD value of the **whole portfolio** (NFT rows contribute 0) |
| `unrealizedPL` / `realizedPL` / `marginUsed` / `marginAvailable` | **always 0** — omit P/L UI |
| `openPositionCount` / `openTradeCount` | both the holdings count (identical) |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding |
| `position.side` | always `'long'` |

Positions are the largest 50 priced holdings by USD value (spam tokens without a
market rate are dropped), followed by up to 10 `NFT:<symbol>` collection rows
(zero USD — NFTs have no reliable price). With network `all`, same-symbol
holdings merge across chains. Feed items are transactions with Blockscout
explorer links; `limit` caps at 50.
