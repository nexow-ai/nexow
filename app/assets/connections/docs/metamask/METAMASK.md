# MetaMask (watch-only EVM wallet)

A connection is one **public EVM address** (`0x…`) plus a **chain** — paired from the
MetaMask extension or pasted. **Watch-only by design**: no signing, no orders, no
transfers; data comes keyless from Blockscout public APIs, browser-direct.

Chains: `all` (aggregate every supported network — same-symbol holdings merge and
values sum), or one of `ethereum` (default), `base`, `arbitrum`, `optimism`,
`polygon`, `gnosis`, `zksync` — the `chain` stored on the connection.

With `all`, per-chain reads are settled independently: if some Blockscout instances
are down the result is **partial and silent** (only a total failure of every chain
throws). Don't present an `all` total as authoritative to the cent.

## Surfaces (always pass `provider: 'metamask'`)

- `ctx.data.account({ provider: 'metamask' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'metamask' })` → `Position[]`
- `ctx.data.feed({ provider: 'metamask', limit: 25 })` → recent transactions
- ❌ `history()` / `subscribe()` **throw** — a wallet is not a candle source. Chart
  a held asset via a market venue instead (e.g. `provider: 'binance'`, symbol `ETHUSDT`).

## Field semantics — READ CAREFULLY

On-chain data has **no cost basis**, so the fields are repurposed honestly:

| Field | Meaning here |
| --- | --- |
| `account.currency` | always `'USD'` |
| `account.balance` | USD value of the **single largest native-coin row** (ETH / POL / xDAI). With `chain: 'all'` this is **not** the sum of every chain's native coin: same-symbol ETH merges across chains, but POL and xDAI stay separate rows and only the biggest one is reported. Use `nav` for the portfolio total, and don't label `balance` "cash" |
| `account.nav` | USD value of the **whole portfolio** (native + priced ERC-20s; NFT rows contribute 0) |
| `account.unrealizedPL` / `realizedPL` | **always 0** — never render as "break-even"; omit P/L UI |
| `account.marginUsed` / `marginAvailable` | **always 0** |
| `account.openPositionCount` / `openTradeCount` | both the holdings count (identical) |
| `position.units` | token amount held |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding (its portfolio weight) |
| `position.side` | always `'long'` |

Positions are the **largest 50 priced holdings by USD value**; unpriced tokens
(airdrop spam without a market rate) are dropped. `position.symbol` is the token
ticker (`ETH`, `USDC`, …). After the priced holdings come up to 10 **NFT collection
rows** (`symbol` = `NFT:<collection>`, `units` = tokens owned, price/value 0 — NFTs
have no reliable market price; don't chart their "value").

## Activity feed

Each `feed()` item is one transaction: `text` like `"Sent 0.25 ETH to 0x12…cd"`,
`"Received 100 USDC from 0xab…ef"` (token transfers surface as `"Called transfer on …"`),
failed ones prefixed `[failed]`. `createdAt` is unix seconds; `url` links to the
Blockscout explorer page; `channel` is the wallet address. `limit` caps at 50.

## Multiple wallets / chains

Each address+chain pair is its own connection. Target one with
`connectionId`/`account` in any call, or omit to use the default connection.
