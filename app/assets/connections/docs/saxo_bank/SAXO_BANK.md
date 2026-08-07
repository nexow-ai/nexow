# Saxo Bank

Global multi-asset broker via the Saxo OpenAPI (gateway.saxobank.com). v1 keeps
the data surface **FX-spot-focused** (`AssetType=FxSpot`) — candles, portfolio
balances, positions, and order routing.

## Auth

Saxo's real auth is a full OAuth2 code flow, but the developer portal hands out
a **24-hour bearer token** for the SIM environment with one click, so v1 keeps
the honest, simple shape: the user pastes that token directly as the
connection's `apiKey`. A live token instead comes from a real registered OAuth
app. Every call sends `Authorization: Bearer <token>`.

**Saxo 401s come back with an empty body** (verified by probe) — the adapter
supplies its own readable message on a 401, including the SIM-token-expiry hint
(`"SIM tokens from the developer portal expire after 24 hours — mint a fresh
one and reconnect."`).

## Routing

**Proxy-only** — every call routes through `/api/connections/saxo-bank`. Saxo's
gateway serves **no CORS headers for our origin** (verified by probe — even
401 responses are bare), so this is proxy-only regardless of the token being a
short-lived bearer rather than a raw secret.

## Instrument addressing (Uic, not symbol)

Saxo addresses instruments by a numeric **Uic** (identifier), not by symbol.
The adapter resolves a symbol like `'EURUSD'` → Uic once via
`GET /ref/v1/instruments?Keywords=EURUSD&AssetTypes=FxSpot` (exact `Symbol`
match preferred over the first fuzzy result — the search also returns FX
forwards etc. for the same keyword) and **caches the Uic per environment**
(Uics are stable identifiers, so this avoids a lookup on every candle poll).

## Endpoints/methods used

| Purpose | Endpoint | Notes |
| --- | --- | --- |
| Candles | `GET /chart/v3/charts?AssetType=FxSpot&Uic=&Horizon=&Count=&Mode=UpTo` | → `{ Data: [{ Time, Open/High/Low/Close or *Bid/*Ask, Volume }] }` |
| Instrument lookup | `GET /ref/v1/instruments?Keywords=&AssetTypes=FxSpot` | → `{ Data: [{ Identifier, Symbol, AssetType, Description }] }` |
| Client key | `GET /port/v1/users/me` | → `{ ClientKey }` — cheapest authenticated read, used as the token check |
| Accounts | `GET /port/v1/accounts/me` | → `{ Data: [{ AccountId, AccountKey, Currency, DisplayName }] }` |
| Balances (all) | `GET /port/v1/balances/me` | Used when no specific account is selected |
| Balances (one account) | `GET /port/v1/balances?ClientKey=&AccountKey=` | Used when `connectionId`/`account` targets one account |
| Positions | `GET /port/v1/positions/me?FieldGroups=PositionBase,PositionView,DisplayAndFormat` | → `{ Data: [...] }`, shape below |
| Place order | `POST /trade/v2/orders` | Market/limit against a resolved Uic + AccountKey |

### Candle bars: FX bid/ask, no traded volume

`GET /chart/v3/charts` returns plain OHLC for some asset types but **FX comes
as separate bid/ask OHLC** (`OpenBid`/`OpenAsk`, etc., no plain `Open`) — the
adapter takes the mid of bid/ask per field when plain OHLC is absent. FX has no
traded volume, so `volume` is always 0 for FX candles.

Common interval → Saxo `Horizon` (bar length in **minutes**, a fixed set —
unmapped input falls back to 60): `1m→1`, `5m→5`, `15m→15`, `30m→30`, `1h→60`,
`2h→120`, `4h→240`, `8h→480`, `1d→1440`, `1w→10080`, `1M→43200`. `Count` (bar
limit) is capped at **1200** — Saxo's own ceiling.

### Position fields

```json
{
  "PositionBase": { "Amount": -10000, "OpenPrice": 1.085, "Uic": 21, "AssetType": "FxSpot", "AccountKey": "..." },
  "PositionView": { "ProfitLossOnTrade": 12.3, "CurrentPrice": 1.086 },
  "DisplayAndFormat": { "Symbol": "EURUSD", "Currency": "USD" }
}
```

`PositionBase.Amount` is **signed** (negative = short). `unrealizedPL` maps
from `PositionView.ProfitLossOnTrade` (Saxo's own figure); `realizedPL` is
always 0 (not exposed per position). Saxo **nets per instrument** in netting
mode, so closing = the opposite order for the full held `Amount`, addressed by
that position's own `Uic`/`AccountKey`.

### Order body

```json
{
  "Uic": 21, "AssetType": "FxSpot",
  "BuySell": "Buy" | "Sell",
  "Amount": <abs units>,
  "OrderType": "Market" | "Limit",
  "OrderPrice": <number>,      // limit only
  "ManualOrder": true,
  "AccountKey": "...",
  "OrderDuration": { "DurationType": "DayOrder" | "GoodTillCancel" }
}
```

`ManualOrder: true` is Saxo's required order-origin flag and is always set.
Response `{ OrderId }` on acceptance → `pending`; rejections arrive as HTTP
errors (handled by the transport), so a response with no `OrderId` maps to
`unknown`.

## Environments

| Value | Base path | Notes |
| --- | --- | --- |
| `demo` (Simulation/SIM) | `gateway.saxobank.com/sim/openapi` | 24h developer-portal token |
| `live` | `gateway.saxobank.com/openapi` | Token from a real registered OAuth app |

## Gotchas

- **SIM tokens expire in 24 hours** with no refresh mechanism in v1 — the
  reconnect flow is "mint a fresh token, paste it again."
- **Symbols**: FX pairs only, concatenated and uppercased —
  `EUR/USD`/`eur_usd`/`EUR-USD` all normalize to `EURUSD` (slashes, dashes,
  underscores, spaces stripped).
- **`realizedPL` is always 0** and `marginUsed`/`marginAvailable` on positions
  are not populated per-position (only on the account summary, from the
  balances endpoint) — don't expect per-trade margin figures.
- Saxo **throttles per app/session** (429 + `X-RateLimit-*` headers); poll
  cadence is deliberately conservative (10s for ≤5min bars, 20s for ≤1h, 30s
  above) and the proxy forwards 429s untouched for the client's poll loop to
  back off on.
- **multiAccount is true** — target a specific account via
  `connectionId`/`account`; omitting it falls back to the credential's first
  account for order placement.

## External references

- [Saxo OpenAPI — Learn](https://www.developer.saxo/openapi/learn)
- [Saxo developer portal](https://www.developer.saxo/)
