# Coinbase Wallet (watch-only EVM wallet)

The **self-custody** Coinbase Wallet — NOT the Coinbase exchange (that is the separate
`coinbase` venue with real trading). A connection is one **public EVM address** (`0x…`)
plus a **chain** — paired from the extension or pasted. **Watch-only by design**: no
signing, no orders, no transfers; data comes keyless from Blockscout public APIs.

Chains: `all` (aggregate every supported network — same-symbol holdings merge and
values sum), or one of `ethereum` (default), `base`, `arbitrum`, `optimism`,
`polygon`, `gnosis`, `zksync`. With `all`, a chain whose Blockscout instance is down
is skipped **silently** (only a total failure throws), so the aggregate can be partial.

## Surfaces (always pass `provider: 'coinbase_wallet'`)

- `ctx.data.account({ provider: 'coinbase_wallet' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'coinbase_wallet' })` → `Position[]`
- `ctx.data.feed({ provider: 'coinbase_wallet', limit: 25 })` → recent transactions
- ❌ `history()` / `subscribe()` **throw** — chart held assets via a market venue.

## Field semantics — READ CAREFULLY

Identical to the other EVM wallet venues; on-chain data has **no cost basis**:

| Field | Meaning here |
| --- | --- |
| `account.balance` | USD value of the **single largest native-coin row** — with `chain: 'all'` NOT the sum across chains (ETH merges, POL/xDAI stay separate and only the biggest is reported). Use `nav` for the total |
| `account.nav` | USD value of the **whole portfolio** (NFT rows contribute 0) |
| `unrealizedPL` / `realizedPL` / `marginUsed` / `marginAvailable` | **always 0** — omit P/L UI |
| `openPositionCount` / `openTradeCount` | both the holdings count (identical) |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding |
| `position.side` | always `'long'` |

Positions are the largest 50 priced holdings by USD value (unpriced spam dropped),
followed by up to 10 `NFT:<symbol>` collection rows (zero USD — no reliable NFT price). Feed
items are transactions ("Sent 0.25 ETH to 0x12…cd", `[failed]` prefix on errors),
`createdAt` unix seconds, `url` → Blockscout explorer, `limit` caps at 50.
