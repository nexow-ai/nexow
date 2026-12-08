# Watch-only wallets by pasted address (Rainbow, Rabby, Safe, Solflare, Trezor, Exodus, Backpack, Bitget Wallet, Keplr, Argent)

A connection is **one public address**, pasted — no login, no key, no extension
pairing. **Watch-only by design**: no signing, no orders, no transfers; every read
is keyless and browser-direct. Each venue reuses a shared chain engine:

| Venue id | Accepts | Engine |
| --- | --- | --- |
| `rainbow`, `rabby`, `safe` | EVM `0x…` | Blockscout (same as `ledger`) |
| `solflare` | Solana base58 | Jupiter (same as `phantom`) |
| `trezor`, `exodus`, `bitget_wallet` | Bitcoin `bc1…`/`1…`/`3…`, EVM `0x…`, Solana | routed by address format |
| `backpack` | Solana, EVM `0x…` | routed by address format |

EVM addresses read the connection's **network**: `all` (every supported chain;
a chain whose instance is down is skipped silently) or one of `ethereum`
(default), `base`, `arbitrum`, `optimism`, `polygon`, `gnosis`, `zksync`. The
network setting is ignored for Bitcoin and Solana addresses. Bitcoin is
mainnet only; an xpub is refused (one address per connection). BNB Chain,
Cosmos and Starknet are not read.

## Surfaces (always pass the venue id as `provider`)

- `ctx.data.account({ provider: 'trezor' })` → `AccountSummary`
- `ctx.data.positions({ provider: 'trezor' })` → `Position[]`
- `ctx.data.feed({ provider: 'trezor', limit: 25 })` → recent transactions
  (`limit` caps at 50). Bitcoin items read `Received 0.0123 BTC` / `Sent …`
  with a mempool.space link, unconfirmed ones prefixed `[unconfirmed]`. Solana
  items are **best-effort** (Solana's public RPC blocks some networks and the
  feed then returns `[]`) — always render an empty state.
- ❌ `history()` / `subscribe()` **throw** — chart a held asset via a market venue.

## Field semantics — READ CAREFULLY

On-chain data has **no cost basis**:

| Field | Meaning here |
| --- | --- |
| `account.balance` | USD value of the native coin (BTC, SOL, or the summed native rows of an EVM read) |
| `account.nav` | USD value of the **whole portfolio** |
| `unrealizedPL` / `realizedPL` / `marginUsed` / `marginAvailable` | **always 0** — omit P/L UI |
| `openPositionCount` / `openTradeCount` | both the holdings count (identical) |
| `position.averagePrice` | **current** USD price (NOT entry price) |
| `position.marginUsed` | USD value of the holding |
| `position.side` | always `'long'` |

A Bitcoin address has a single `BTC` position (confirmed + unconfirmed balance)
priced at mempool.space's BTC/USD spot; if the price read fails, `price` and
`usd` are 0 while `units` stays correct. EVM and Solana positions follow the
`ledger` / `phantom` docs (largest 50 priced holdings; EVM adds up to 10
`NFT:<symbol>` rows at zero USD).

## Keplr (Cosmos) and Argent (Starknet)

Same surfaces and field semantics; activity (`feed()`) is not available for these two.
An Ethereum address (`0x` + 40 hex) on either venue reads exactly like the EVM wallets above.

- **Keplr** — a bech32 address picks its chain: `cosmos1…` Cosmos Hub, `osmo1…` Osmosis,
  `celestia1…`, `dydx1…`, `akash1…`, `axelar1…`, `neutron1…`, `stride1…`, `juno1…`,
  `stars1…`, `noble1…`, `sei1…`, `kava1…`, `inj1…`, `dym1…`. Positions are spendable
  balances plus IBC tokens whose base denom is known (native coins of those chains,
  USDC, USDT, stATOM/stOSMO/stTIA); unknown IBC denoms are left out. Delegated stake is
  its own row, e.g. `ATOM (staked)` (not `native`). With **Cosmos chains → All**, a
  coin-type-118 address is read on every 118 chain at once (same key, same account
  bytes under each prefix) and same-symbol rows merge. Source: cosmos.directory LCD.
- **Argent** — a Starknet account (`0x` + up to 64 hex) reads ETH, STRK, USDC, USDC.e,
  USDT, WBTC, DAI and wstETH on-chain (`balance_of`, publicnode RPC). ETH and STRK are
  the `native` rows.
- Both: `ctx.data.venueGet({ provider: 'keplr' | 'argent', path: '/holdings' })` →
  `[{ symbol, units, price, usd }]`. Prices come from DefiLlama; a failed price read
  leaves `price`/`usd` at 0 with `units` intact.
