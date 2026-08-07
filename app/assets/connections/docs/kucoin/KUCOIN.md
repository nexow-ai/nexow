# KuCoin

Local reference for the KuCoin REST API used in Nexow. Covers crypto **Spot**
market data, account balances and trading. No demo/sandbox network exists —
keys are always live. Derived from the official docs at
[kucoin.com/docs-new](https://www.kucoin.com/docs-new) and trimmed for
offline use.

## How Nexow exposes KuCoin (read this first)

- **Symbols** are dash-separated, uppercase: `BTC-USDT`. Other separators
  (`/`, `_`, space) are converted to dashes; a concatenated `BTCUSDT` is split
  on a known quote suffix (`USDT`, `USDC`, `TUSD`, `USD`, `BTC`, `ETH`, `KCS`,
  `EUR`, `BRL`, longest match first). Defaults to `BTC-USDT`.
- **Interval "type" tokens are worded**: `1min, 3min, 5min, 15min, 30min,
  1hour, 2hour, 4hour, 6hour, 12hour, 1day, 1week`. Nexow maps
  `1m,3m,5m,15m,30m,1h,2h,4h,6h,12h,1d,1w` to those; anything else falls back
  to `1hour`.
- **Market data is keyless**, but unlike Binance/OKX/Bybit it does **not** run
  browser-direct — see Routing below. `ctx.data.history({ provider:'kucoin',
  symbol:'BTC-USDT' })` and `subscribe(...)` still work with no connection.
- **Account data + trading need an API key** (key + secret + passphrase, v2/v3
  format). One KuCoin credential reaches **one spot account** — no `account`
  selector, no demo/sandbox environment.
- Use `ctx.data.account({ provider:'kucoin' })`, `positions(...)`,
  `order(...)` and `closePosition(...)` exactly as for any broker. Spot has no
  margin/positions concept: `account()` shows the stablecoin/fiat cash
  balance, `positions()` lists non-stable holdings as long pseudo-positions
  (Binance/Kraken spot parity).

## Routing & CORS

KuCoin serves **no `Access-Control-Allow-Origin` for our origin on any
endpoint** — verified for the public candles GET, its `OPTIONS` preflight,
and even the `POST /api/v1/bullet-public` call that mints a WebSocket token.
So, unlike OKX/Bybit/Binance, **everything routes through the Nitro proxy**
`/api/connections/kucoin`, keyless candle history included (sent unsigned,
`signed:false`). Because the WS token mint is also blocked, there is no
native push stream: **live "subscribe" is REST polling** of the same candles
endpoint (`pollingSubscribe`, taking the newest of the last 2 candles) — 15s
cadence for intraday intervals, 30s for daily/weekly. Signed account/order
calls add the v2/v3 signature headers (`signed:true`) server-side so the
secret never signs in the browser. Public GETs are additionally coalesced and
briefly cached server-side (`cachedProxyFetch`) to spare the shared egress IP;
signed calls are never cached.

## Authentication

Every signed request carries five headers, computed server-side in the proxy:

- `KC-API-KEY` — the API key id.
- `KC-API-SIGN` — `base64(HMAC-SHA256(secret, timestamp + METHOD + endpoint + body))`,
  where `endpoint` **includes the query string** and `body` is the exact JSON
  string sent (empty for GET).
- `KC-API-TIMESTAMP` — ms epoch.
- `KC-API-PASSPHRASE` — **not the raw passphrase**: it's
  `base64(HMAC-SHA256(secret, passphrase))` (API key version 2/3 requires the
  passphrase itself to be signed). A wrong secret produces an "invalid
  passphrase" error even if the passphrase string is correct.
- `KC-API-KEY-VERSION` — `'2'`.

The secret and passphrase transit the proxy and are never persisted or
logged.

## Key REST endpoints

| Purpose      | Endpoint                     | Auth                       |
| -------------- | ----------------------------- | --------------------------- |
| Candles/history  | `GET /api/v1/market/candles`  | public (unsigned, proxied) |
| Accounts (balances) | `GET /api/v1/accounts`        | signed                      |
| Place order        | `POST /api/v1/orders`         | signed                      |

`/market/candles` params: `symbol`, `type` (worded interval). Response rows
are **newest-first** strings **`[time(s), open, CLOSE, HIGH, low, volume,
turnover]`** — note close comes **before** high/low, unlike every other venue
in this doc set (OKX/Bybit/Binance use o,h,l,c). `time` is already unix
**seconds**. KuCoin returns up to ~1500 rows for a request; Nexow trims to
the requested `limit` (clamped 1–1500, default 300) by keeping the newest N.

Order params (`/api/v1/orders`): `clientOid` (required, minted fresh per
attempt with `crypto.randomUUID()` — dedupes retries), `symbol`, `side`
(`buy`/`sell`, from the sign of `units`), `type` (`limit`/`market`), `size`
(absolute `units`, string), `price` (limit only). The ack carries just
`{ orderId }` (no fill detail), so a successful order is `'pending'`.

Accounts (`/api/v1/accounts`) rows are **currency × type buckets**:
`{ currency, type: 'main'|'trade'|'margin'|…, balance, available }`.
Stablecoin/fiat currencies (`USDT, USDC, TUSD, PYUSD, DAI, USD, EUR, BRL`) are
summed as cash (`balance`) with the `'trade'`-type bucket's `available`
reported as `marginAvailable`; every other currency with a positive balance
becomes a long pseudo-position (entry price unknown, summed across buckets).

`closePosition`: reads the `'trade'`-type balance for the base currency and
market-sells the full `available` quantity via `/api/v1/orders` — spot has no
position to flatten, so "closing" just liquidates the held balance
(Binance/Kraken spot parity).

## Gotchas

- **Fully proxy-only** — there is no direct-mode toggle for KuCoin (the
  browser-direct doc lists it under "No ACAO on anything"). Every call,
  keyless or not, transits `/api/connections/kucoin`.
- **No push stream** — "live" candles are polled, not pushed. Don't assume
  sub-second latency; the poll cadence (15s/30s) is the real update rate.
- **Candle row field order is o, c, h, l** — close before high/low. Mapping
  it as o,h,l,c (the common order) silently swaps high and close.
- `KC-API-PASSPHRASE` is HMAC-signed, not the raw passphrase — a detail that
  only matters server-side, but explains why a correct-looking passphrase can
  still 401 if the secret is wrong.
- No demo/sandbox network — every credential here trades real funds.
- Spot only: no leverage, margin, or real position P&L — `positions()` is
  synthetic (holdings, not tracked entries).

## Reference

- API reference: <https://www.kucoin.com/docs-new>
