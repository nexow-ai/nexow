# Polymarket

On-chain prediction market on **Polygon** — the largest by volume. Every market is a
**binary YES/NO outcome** (will X happen?), and each outcome is an ERC-1155 token whose
price is the market's **implied probability**, quoted **0–1 in dollars**: a share pays
**$1** if the outcome happens and **$0** if it doesn't, so a price of `0.62` means the
market implies a 62% chance. A Polymarket "candle" is therefore a probability line, not a
typical OHLCV bar.

Two surfaces:

- **Public market data** — **keyless**, served with CORS `*`, so it's called **straight
  from the browser** (no key, no Nexow server). This powers every chart.
- **Read-only portfolio** — add a **public wallet address** (your Polygon proxy-wallet
  `0x…`) to watch that account's positions, value and P&L. No secret, no signing.

> **No order placement.** Polymarket order entry is on-chain: each order is an EIP-712
> struct signed with the wallet's private key, and trading also needs one-time USDC + CTF
> allowances granted to the Exchange contract. That would mean holding a raw EVM private
> key in browser/Nexow JS, which this connector deliberately does not do. Place orders with
> [Polymarket's own client / UI](https://docs.polymarket.com/); Nexow charts the prices and
> mirrors your positions read-only.

US access is restricted by Polymarket.

## Hosts (all public, keyless, CORS `*`)

| API | Base URL | Used for |
| --- | --- | --- |
| Gamma | `https://gamma-api.polymarket.com` | market metadata; resolve a slug → outcome token ids |
| CLOB | `https://clob.polymarket.com` | `/prices-history` (the chart series), `/book` |
| Data | `https://data-api.polymarket.com` | `/positions`, `/value` for a wallet address |

## Symbols

An instrument is **one outcome token**. Three ways to name it (Yes / first outcome is the
default):

| You type | Means |
| --- | --- |
| `will-it-rain-in-nyc-today` | the market's **Yes** outcome (default) |
| `will-it-rain-in-nyc-today:No` | the **No** outcome (label match) |
| `presidential-election-winner-2024#1` | outcome **index 1** |
| `0x1fad…772be:Yes` | a **0x condition id** + outcome |
| `980224…996227` | a raw **CLOB token id** (already a specific outcome) |

The slug is the trailing part of a market's Polymarket URL. A token id is a long all-digit
ERC-1155 asset id and pins the outcome by itself (no selector). Slugs and condition ids are
resolved through Gamma (`GET /markets?slug=…` / `?condition_ids=0x…`), whose
`clobTokenIds` / `outcomes` arrays pair each outcome label with its token id.

## Candles — `GET /prices-history`

```
GET https://clob.polymarket.com/prices-history?market={tokenId}&startTs={unixSec}&endTs={unixSec}&fidelity={minutes}
→ { "history": [ { "t": 1700000000, "p": 0.55 }, … ] }
```

`fidelity` is the sampling resolution **in minutes**; the Nexow interval maps onto it
(`1m`→1, `1h`→60, `1d`→1440, `1w`→10080, …). The window (`startTs`/`endTs`) is sized to the
requested bar count. Each `{t,p}` point becomes a flat candle (`open=high=low=close=p`,
`time=t` in unix seconds); there is no per-point volume. Live updates **poll** the same
endpoint for the latest point (prediction prices move slowly; no signed WebSocket needed).

## Read-only portfolio — Data API (by wallet address)

```
GET https://data-api.polymarket.com/value?user={0xAddress}      → [ { "user", "value" } ]
GET https://data-api.polymarket.com/positions?user={0xAddress}  → [ { asset, conditionId, size, avgPrice, curPrice, currentValue, cashPnl, realizedPnl, title, slug, outcome, … }, … ]
```

- **Account** maps `value` to balance/NAV (the Data API exposes the value of the held
  positions, not a separate USDC cash balance), `cashPnl` summed to unrealized P&L and
  `realizedPnl` to realized P&L.
- **Positions** are always **long** an outcome (a "short" is just holding the opposite
  outcome). Each is re-charted as `slug:outcome`. `size` is the share count, `avgPrice` the
  entry probability, `currentValue` the capital at work.

The address is a **public** identifier — it can read any account's positions and value, and
holds no signing power.
