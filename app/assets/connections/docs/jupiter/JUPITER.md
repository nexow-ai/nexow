# Jupiter

Solana's DEX **liquidity aggregator** — token prices, OHLC charts, and a
read-only wallet balances view, all keyless and browser-direct. On-chain swap
routing/execution exist on Jupiter itself but are **not** wired here — see
Gotchas.

## Auth

**Keyless for charts.** A connection optionally carries a **public Solana
wallet address** (`meta.walletAddress`) to unlock the read-only balances view
— no secret, no signing. `validate()` proves the keyless data path is
reachable (a WSOL spot-price read) when no address is set, or resolves the
address's holdings (and one `ConnectionAccount` for it) when one is.

## Routing — browser-direct, two public hosts

Both hosts are verified CORS-open (ACAO echoes our origin) — no key, no Nitro
proxy (the Polymarket shape):

| Host | Used for |
| --- | --- |
| `https://lite-api.jup.ag` | `/price/v3` spot USD prices, `/ultra/v1/balances/{address}` wallet holdings, `/tokens/v2/search` token metadata — the documented free tier, same endpoints the `phantom` adapter trusts |
| `https://datapi.jup.ag` | `/v2/charts/{mint}` — real OHLCV chart history. **Not in Jupiter's published docs** — it's the jup.ag frontend's own chart API, treated as best-effort: if it disappears, `fetchHistory`/candle `subscribe` fail with the upstream error while spot prices and balances (on lite-api) keep working |

**Never call Solana's raw RPC here** (`api.mainnet-beta.solana.com`) — it 403s
many networks and rate-limits hard; all reads go through Jupiter's own hosts.

## Endpoints used

- **Candles**: `GET /v2/charts/{mint}?interval={token}&to={epochMs}&candles={limit}&type=price`
  → `{ candles: [{ time, open, high, low, close, volume }] }`, `time` already
  unix seconds, prices in USD. `to` is epoch **milliseconds**; `candles` caps
  the row count returned.
- **Spot price** (validate probe): `GET /price/v3?ids={mint}` → `{ [mint]: { usdPrice } }`.
- **Wallet balances**: `GET /ultra/v1/balances/{address}` → native SOL +
  SPL token balances, split by `splitJupiterBalances`; token metadata/prices
  backfilled via chunked `GET /tokens/v2/search?query={mint,mint,...}` calls
  (mints batched, WSOL always included in the batch for native-SOL pricing).

### Interval mapping (`DATAPI_INTERVALS`)

| Nexow | datapi token |
| --- | --- |
| `1m`/`5m`/`15m`/`30m` | `1_MINUTE`/`5_MINUTE`/`15_MINUTE`/`30_MINUTE` |
| `1h`/`2h`/`4h`/`8h` | `1_HOUR`/`2_HOUR`/`4_HOUR`/`8_HOUR` |
| `1d`/`1w`/`1M` | `1_DAY`/`1_WEEK`/`1_MONTH` |

Verified live against `/v2/charts` — an unrecognized token 400s with
`"Expected union value"`, so this map is the full accepted set (not a
best-guess subset). Unlisted intervals default to `1h`.

## Symbol addressing

An instrument is an **SPL token mint address** (base58, 32–44 chars).
`SOL` (any case) is a special-cased alias for the **wrapped-SOL mint**
(`So11111111111111111111111111111111111111112`) — how Jupiter prices native
SOL. Anything else must already be a valid base58 mint or the symbol is
rejected before any network call.

```
SOL                                              → wrapped SOL
JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN       → JUP mint
EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v      → USDC mint
```

## Read-only portfolio (by wallet address)

`fetchAccount`/`fetchPositions` resolve the address from
`meta.walletAddress` → `apiKey` (a wallet address typed into that slot is
tolerated) → `meta.accountId`, then normalize it and call the same
lite-api balances + token-search path as `validate`. Currency is **USD**;
`balance` is the native-SOL sleeve, `nav` the whole portfolio's USD value —
on-chain reads have no cost basis, so P&L is honestly 0 rather than a guess.

## Gotchas

- **No order placement.** Executing a Jupiter swap means signing a Solana
  transaction with the wallet's ed25519 private key — the key-downgrade this
  codebase refuses (Polymarket precedent). Nexow charts prices and mirrors
  balances read-only; swap on Jupiter's own UI/SDK.
- **`datapi.jup.ag` is undocumented** — an unannounced shape change there
  would break chart history specifically while prices/balances (on the
  documented `lite-api`) keep working.
- Token metadata lookups are chunked and best-effort (`Promise.allSettled`) —
  a token missing from `/tokens/v2/search` still counts toward `units` but
  prices at 0, so `nav` can under-count exotic/new tokens.
