# Rithmic

Local reference for the **Rithmic R | Protocol API** as exposed through Nexow.
Covers low-latency futures market data, account data and trading. Derived from
Rithmic's published protocol (the `.proto` message set) and trimmed for offline use.

## How Nexow exposes Rithmic (read this first)

Rithmic has **no REST/JSON API**. Its R | Protocol API is **Protocol Buffers over a
secure WebSocket** (`wss://…:443`), framed as a 4-byte length prefix + a protobuf
body and dispatched by a numeric `template_id`. Work is split across independent
**"plants"**, each its own WebSocket + login:

| Plant            | Used for                                  |
| ---------------- | ----------------------------------------- |
| `HISTORY_PLANT`  | Historical OHLC time bars (replay)        |
| `TICKER_PLANT`   | Front-month contract resolution           |
| `ORDER_PLANT`    | Account list + order placement / exit     |
| `PNL_PLANT`      | Position + account P&L snapshots          |

Because the browser can't reasonably hold that protobuf + session state, every call
routes through the Nexow server proxy `/api/connections/rithmic`, which speaks the
wire protocol server-side. Your **username/password transit the proxy but are never
stored**. The gateway host is locked to `*.rithmic.com`.

- Use the standard widget surface with `provider: 'rithmic'`: `ctx.data.history(...)`,
  `subscribe(...)`, `account(...)`, `positions(...)`, `order(...)`, `closePosition(...)`.
- Live candles **poll** the history endpoint (same model as IB/IQFeed) — ~5s for fast
  intraday, ~15s slower intraday, ~60s for daily+.
- **Multi-account:** one login reaches several trading accounts; they're discovered at
  connect. Target one with the optional `account` field, or omit it for the default.

## Connection

There is no single API key. Collect:

- **Username / Password** — your Rithmic login (the username is stored as the
  connection key).
- **System name** — the Rithmic system, which also encodes demo vs live, e.g.
  `Rithmic Test`, `Rithmic Paper Trading` (practice), `Apex`, `TopstepTrader`,
  `Rithmic 01` (live). Systems containing *test* / *paper* / *demo* are treated as a
  practice environment.
- **Gateway URL** — the `wss://…rithmic.com:443` connection point for your system /
  region. The test gateway is `wss://rituz00100.rithmic.com:443`.
- **App name / App version** — Rithmic requires an **approved app**. You obtain a
  developer kit and pass Rithmic's **conformance test** (connect your app to the order
  plant for observation) before they bless your `app_name` and hand over **production**
  gateway URLs. Request access at <https://www.rithmic.com/apis>.

> ⚠️ **Untested live:** Rithmic can't be exercised end-to-end without an approved app +
> production credentials, and the **test gateway carries no historical data**. The
> wire codec is unit-tested and the flow is built to Rithmic's published protocol, but
> validate against your own account before trusting it for live trading.

`validate()` logs into the order plant, enumerates your accounts, and falls back to a
history-plant login for data-only users.

## Symbol format

Futures need a **symbol and an exchange**. Nexow accepts:

- **Dated contract** — `ESM5.CME` (E-mini S&P, June 2025), `NQU5.CME`, `CLZ5.NYMEX`.
  Month codes: F G H J K M N Q U V X Z (Jan…Dec) + a 1–2 digit year.
- **Root** — `ES`, `ES.CME`, `NQ`. The **front-month** contract is resolved for you
  via the ticker plant (cached per session).
- **Explicit exchange** — `SYMBOL.EXCH` or `EXCH:SYMBOL`. Common roots map to
  CME / CBOT / NYMEX / COMEX automatically; anything unknown defaults to **CME**.

Examples: `ES`, `ESM5.CME`, `NQ.CME`, `CL.NYMEX`, `GC.COMEX`, `ZN.CBOT`.

## Interval mapping

Rithmic bar types are `SECOND_BAR` / `MINUTE_BAR` / `DAILY_BAR` / `WEEKLY_BAR`; there
is no native hour bar, so `1h`/`4h` are minute bars with a 60/240 period.

| Nexow interval | Rithmic bar      |
| -------------- | ---------------- |
| `1m`–`30m`     | `MINUTE_BAR` × n |
| `1h`           | `MINUTE_BAR` × 60 |
| `4h`           | `MINUTE_BAR` × 240 |
| `1d`           | `DAILY_BAR`      |
| `1w`           | `WEEKLY_BAR`     |

History is fetched with `RequestTimeBarReplay`; Rithmic caps a replay at ~10,000 bars,
so Nexow paginates by `start_index = last_marker + 1` and slices to the requested
`limit`. A bar's `marker` (epoch-second boundary) is used as the candle time.

## Trading & accounts

- **Place order** (`ctx.data.order`): `RequestNewOrder` with signed `units`
  (positive = buy/long, negative = sell/short), market or limit (`type: 'limit'` +
  `price`), and a `tif` of `DAY` (default) / `GTC` / `IOC` / `FOK`. Rithmic **acks
  acceptance** with an order id; fills stream separately, so the result is `pending`.
  Protective `takeProfit` / `stopLoss` brackets are **not** wired yet.
- **Close position** (`ctx.data.closePosition`): uses Rithmic's dedicated
  `RequestExitPosition`, which flattens the net position for the symbol.
- **Account / positions:** a `RequestPnLPositionSnapshot` on the P&L plant returns
  per-instrument positions and an account summary (balance, margin, buying power,
  open/day P&L). Accounts are identified by the `fcm_id` / `ib_id` / `account_id`
  triple, resolved for you from the login.

## Reference

- Rithmic API suite: <https://www.rithmic.com/products/api-suite>
- Request API access / developer kit: <https://www.rithmic.com/apis>
