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
| Gamma | `https://gamma-api.polymarket.com` | `GET /markets` — market metadata; resolve a slug / condition id → outcome token ids |
| CLOB | `https://clob.polymarket.com` | `GET /prices-history` — the chart series (the only CLOB endpoint the adapter calls) |
| Data | `https://data-api.polymarket.com` | `GET /positions`, `GET /value` for a wallet address |

## Symbols

An instrument is **one outcome token**. Three ways to name it (Yes / first outcome is the
default):

| You type | Means |
| --- | --- |
| `will-china-invade-taiwan-before-2027` | the market's **Yes** outcome (default) |
| `will-china-invade-taiwan-before-2027:No` | the **No** outcome (label match) |
| `will-the-us-invade-iran-before-2027:Yes` | explicit **Yes** |
| `will-china-invade-taiwan-before-2027#1` | outcome **index 1** |
| `0x1fad…772be:Yes` | a **0x condition id** + outcome |
| `980224…996227` | a raw **CLOB token id** (already a specific outcome) |

> **Slugs rot.** Prediction markets settle and disappear, and an unresolvable slug throws
> `No Polymarket market found for "…"`. Never invent one from memory — take it from the
> user, or from a held position's `symbol` (`slug:Outcome`) — and render a clear error
> state. The examples above are the ones the adapter's own spec pins and the live test
> suite re-verifies.

The slug is the trailing part of a market's Polymarket URL. A token id is a long all-digit
ERC-1155 asset id (16+ digits) and pins the outcome by itself (no selector). Slugs and
condition ids are resolved through Gamma (`GET /markets?slug=…` / `?condition_ids=0x…`),
whose `clobTokenIds` / `outcomes` arrays pair each outcome label with its token id; a
resolution is cached for 5 minutes. A text selector that matches no outcome label (and
isn't `yes`/`no`) throws with the market's real outcome list.

## Candles — `GET /prices-history`

```
GET https://clob.polymarket.com/prices-history?market={tokenId}&startTs={unixSec}&endTs={unixSec}&fidelity={minutes}
→ { "history": [ { "t": 1700000000, "p": 0.55 }, … ] }
```

`fidelity` is the sampling resolution **in minutes**; the Nexow interval maps onto it
(`1m`→1, `5m`→5, `15m`→15, `30m`→30, `1h`→60, `4h`→240, `1d`→1440, `1w`→10080 — an
unrecognised interval defaults to `1h`). The window (`startTs`/`endTs`) is sized to the
requested bar count; `history()` clamps `limit` to 1…1000. Each `{t,p}` point becomes a
flat candle (`open=high=low=close=p`, `time=t` in unix seconds, **`volume` always 0**) —
so candlestick/volume renderings are meaningless here; draw a line. Live updates **poll**
the same endpoint for the latest point (~15s under 1h fidelity, ~30s at or above it; no
signed WebSocket needed).

## Read-only portfolio — Data API (by wallet address)

```
GET https://data-api.polymarket.com/value?user={0xAddress}      → [ { "user", "value" } ]
GET https://data-api.polymarket.com/positions?user={0xAddress}  → [ { asset, conditionId, size, avgPrice, curPrice, currentValue, cashPnl, realizedPnl, title, slug, outcome, … }, … ]
```

Normalized field semantics (`ctx.data.account()` / `ctx.data.positions()`), currency `USDC`:

| Field | Meaning here |
| --- | --- |
| `account.balance` **and** `account.nav` | both the `/value` figure — the Data API exposes the value OF the held positions, not a separate USDC cash balance, so the two are identical |
| `account.unrealizedPL` | summed `cashPnl` across open positions |
| `account.realizedPL` | summed `realizedPnl` across open positions |
| `account.marginUsed` / `marginAvailable` | **always 0** — no margin concept |
| `account.openPositionCount` **and** `openTradeCount` | both the open-position count |
| `position.symbol` | `slug:Outcome` (re-chartable with `history()`), falling back to the raw token id when the slug/outcome is missing |
| `position.units` | `size` — the share count |
| `position.side` | `'long'` (or `'flat'`); a "short" is just holding the opposite outcome |
| `position.averagePrice` | `avgPrice` — the **entry** probability (0–1), unlike the wallet venues |
| `position.unrealizedPL` | `cashPnl` — the open P&L |
| `position.realizedPL` | `realizedPnl` |
| `position.marginUsed` | `currentValue` — the capital at work |

Zero-`size` rows are filtered out of both calls.

The address is a **public** identifier — it can read any account's positions and value, and
holds no signing power. Charts need no connection at all; only the portfolio calls do
(they throw "Add your Polymarket wallet address…" when the connection has none).
