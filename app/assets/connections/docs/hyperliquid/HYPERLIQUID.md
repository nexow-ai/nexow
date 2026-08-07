# Hyperliquid

On-chain **perp + spot order-book DEX** running its own L1 — keyless candles
and a live WebSocket stream, plus a read-only portfolio view for any wallet
address.

## Auth

**Keyless for data.** A connection carries only a **public 0x wallet
address** (`meta.walletAddress`, 40 hex chars) for the read-only portfolio
view — nothing else is accepted. The adapter **deliberately never reads
`conn.apiKey`**: even if something is pasted into that slot (e.g. a private
key, which the connect form should not be collecting for this venue), it's
ignored rather than used, so a leaked private key never gets legitimized by
being "used" to validate. `validate()` calls `clearinghouseState` for the
address (answers with zeros for an unseen address — this just confirms the
address parses and the API is reachable) and returns one `ConnectionAccount`.

## Routing — browser-direct, keyless

Both surfaces are verified CORS `*` (POST answers with
`Access-Control-Allow-Origin: *` and a permissive preflight) — no key, no
Nitro proxy (the Polymarket shape):

| Surface | URL | Used for |
| --- | --- | --- |
| Info API | `POST https://api.hyperliquid.xyz/info` | `candleSnapshot` (history), `clearinghouseState` (margin summary + open positions, by wallet) |
| WebSocket | `wss://api.hyperliquid.xyz/ws` | `candle` subscription — the forming bar, pushed live |

`info()` is one POST endpoint keyed entirely by a `type` field in the request
body — there is no per-purpose REST path, everything is `POST /info` with a
different `type`/`req`.

## Endpoints used

- **History**: `POST /info { type: 'candleSnapshot', req: { coin, interval, startTime, endTime } }`
  → array of `{ t, T, s, i, o, c, h, l, v, n }`, `t`/`o`/`h`/`l`/`c`/`v` mapped
  onto `Candle` (`t` ms → unix seconds; `o/h/l/c/v` are **strings**, parsed
  numeric). `startTime`/`endTime` are ms, windowed back `limit+1` bars from
  now so the forming bar is included; `limit` clamps to 1–1000.
- **Live stream**: WS `{ method: 'subscribe', subscription: { type: 'candle', coin, interval } }`
  → pushes `{ channel: 'candle', data: {...same shape...} }` frames; frames
  for a different coin/interval than requested are filtered out client-side
  (one socket could in principle carry several subscriptions). Reconnects on
  close/error with capped exponential backoff (1s→30s, jittered, reset on a
  clean open).
- **Portfolio**: `POST /info { type: 'clearinghouseState', user: address }`
  → `marginSummary.accountValue` (NAV, includes unrealized P&L —
  `balance` backs it out), `withdrawable` (margin available),
  `assetPositions[].position` (open perp positions, filtered to nonzero
  `szi`).

## Symbol addressing

- **Perps**: bare uppercase coin name, no quote — `BTC`, `ETH`, `HYPE`.
  Common suffixes users paste from other venues are stripped:
  `BTC-PERP`/`BTCUSD`/`BTC_USDT` all normalize to `BTC`.
- **Spot**: `BASE/QUOTE` (e.g. `PURR/USDC`) or `@{index}` — both pass through
  unchanged (uppercased for the name form).
- Defaults to `BTC` when empty.

## Intervals

`1m 3m 5m 15m 30m 1h 2h 4h 8h 12h 1d 1w` — Hyperliquid's own tokens, which
match Nexow's interval strings directly (no translation table). Unrecognized
values default to `1h`. (The catalog `spec.intervals` lists a shorter
subset — `1m 5m 15m 30m 1h 4h 1d` — as the commonly-supported set; the full
list above is what the adapter actually accepts.)

## Gotchas

- **No order placement.** Hyperliquid order entry is fully on-chain: every
  action is signed with a wallet's secp256k1 private key (keccak hashing +
  msgpack action digests) — the key-downgrade this codebase refuses. Place
  orders with Hyperliquid's own UI/SDK; this connector is data + read-only
  portfolio by wallet address only, and the catalog marks `trading: false`.
- **`szi` is already signed** — positive = long, negative = short — so side
  derivation is a straight sign check, no separate side field to cross-check.
- **Account currency is always USDC** — all perp margin on Hyperliquid is
  USDC-denominated.
- If a request/subscription targets an address or coin Hyperliquid has never
  seen, responses come back zeroed/empty rather than erroring — don't treat
  an all-zero `clearinghouseState` as a failure signal.
