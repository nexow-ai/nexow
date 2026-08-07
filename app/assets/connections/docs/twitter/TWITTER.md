# X (Twitter)

Social network read through the **X API v2**. A **SOCIAL** connector: it serves a
**feed of posts** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **Bearer token** (required) — an **app-only Bearer token** from the
  [X developer portal](https://developer.x.com/en/portal/dashboard). The token's access
  tier must include the v2 read endpoints (recent search + user timeline); the free tier
  is write-only, so reading needs **Basic or above**.

Proxy-only: the token transits `/api/connections/twitter` and is attached server-side as
`Authorization: Bearer`. Only read endpoints are reachable (`/tweets/search/recent`,
`/users/...`).

## Read a feed

```js
// Keyword search over roughly the last 7 days (recent search):
const posts = await ctx.data.feed({ provider: 'twitter', query: 'NVDA earnings', limit: 10 })

// One account's timeline (handle, with or without @):
const posts = await ctx.data.feed({ provider: 'twitter', channel: 'federalreserve' })
```

- `query` uses the [recent search syntax](https://developer.x.com/en/docs/x-api/tweets/search/integrate/build-a-query)
  (`from:`, `#tag`, `-is:retweet`, …).
- A `channel` feed resolves the handle to a user id first (`/users/by/username/:handle`),
  then reads `/users/:id/tweets`.
- **`query` wins.** If both `query` and `channel` are passed, the keyword search runs and
  the channel is ignored — pass exactly one. With neither, the call throws
  *"Pass a query or a channel (X handle) to read from X"*.
- Each `SocialPost`: `author` = display name, `handle` = username, `metrics` =
  likes/replies/reposts/views from `public_metrics`, `url` = canonical
  `https://x.com/<handle>/status/<id>` (or `https://x.com/i/status/<id>` when the author
  expansion is missing).
- Never populated for X: `channel` and `media` — the adapter requests no media expansion,
  so image/video URLs are not available.

## Limits

- `limit` defaults to **10** and caps at **100**.
- The API requests at least `max_results=5` (v2 minimum) and slices down to your `limit`.
- Rate limits and monthly post caps depend on your API tier; a 429 from upstream is
  surfaced with its message.
