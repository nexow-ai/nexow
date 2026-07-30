# YouTube

Video platform read through the **YouTube Data API v3**. A **SOCIAL** connector: it
serves a **feed of videos** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **API key** (required) — a Google Cloud API key with the
  [YouTube Data API v3](https://console.cloud.google.com/apis/credentials) enabled.

Proxy-only: the key transits `/api/connections/youtube` and is attached server-side as
the `key` query param. Only read endpoints are reachable (`/search`, `/videos`,
`/channels`, `/playlistItems`).

## Read a feed

```js
// Keyword search, newest first:
const posts = await ctx.data.feed({ provider: 'youtube', query: 'fed press conference', limit: 10 })

// A channel's uploads — pass the CHANNEL ID (the UC... form, not a handle):
const posts = await ctx.data.feed({ provider: 'youtube', channel: 'UCYO_jab_esuFRV4b17AJtAw' })
```

- Both paths use `search.list` with `type=video&order=date`.
- Each `SocialPost`: `id` = videoId, `author`/`channel` = channel title, `text` = video
  title + description, `url` = `https://www.youtube.com/watch?v=<id>`, `media[0]` = the
  best thumbnail.

## Limits

- `search.list` costs **100 quota units per call** against the default 10,000/day —
  budget polling accordingly (a widget refreshing each minute burns the day's quota in
  ~100 minutes).
- `maxResults` caps at 50; the adapter clamps your `limit` to that.
