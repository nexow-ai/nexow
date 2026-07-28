# StockTwits

Investor social network read through the **public StockTwits API v2**. A **SOCIAL**
connector with a market-shaped feed: every message is tagged with the tickers it
discusses and often a **Bullish/Bearish** sentiment label — the natural companion to a
price chart. It serves a **feed of messages** (`SocialPost[]`), not candles — a widget
reads it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

**Keyless** — no credential. Optionally store a **default symbol** so feed calls can
omit `channel`. Reads go through the shared open-HTTP proxy
(`/api/connections/http`), which also caches briefly.

## Read a feed

```js
// One ticker's stream ('$' optional; crypto uses the .X suffix):
const posts = await ctx.data.feed({ provider: 'stocktwits', channel: 'AAPL', limit: 25 })
const btc = await ctx.data.feed({ provider: 'stocktwits', channel: 'BTC.X' })

// No channel → trending messages site-wide:
const posts = await ctx.data.feed({ provider: 'stocktwits' })
```

Endpoints used (public, keyless):

```
GET https://api.stocktwits.com/api/2/streams/symbol/<SYMBOL>.json?limit=<n>
GET https://api.stocktwits.com/api/2/streams/trending.json?limit=<n>
```

- Each `SocialPost`: `channel` = the stream's symbol, `text` = the message body with the
  author's sentiment tag prefixed as `[Bullish]` / `[Bearish]` when set (parse it off the
  front if you want to chart sentiment), `metrics.likes` = like count, `url` = the
  stocktwits.com message page.
- No keyword search keyless (`query` is not supported — the card lists no
  `social search`).

## Limits

- A stream page caps at 30 messages.
- Unauthenticated reads are rate-limited to 200 requests/hour per IP — poll one stream
  at ≥60s intervals; the proxy's short cache absorbs multi-widget fan-out.
- Symbols are US tickers plus `.X` crypto pairs (e.g. `BTC.X`, `ETH.X`).
