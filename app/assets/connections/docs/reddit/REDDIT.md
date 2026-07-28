# Reddit

Community discussion platform read through the **public Reddit JSON API** (any listing
URL + `.json`). A **SOCIAL** connector: it serves a **feed of posts** (`SocialPost[]`),
not candles — a widget reads it with `ctx.data.feed(...)`, never
`history()`/`subscribe()`.

## Connect

**Keyless** — no credential. Optionally store a **default subreddit** so feed calls can
omit `channel`. Reads go through the shared open-HTTP proxy (`/api/connections/http`),
which also caches briefly, so many widgets on one subreddit make one request.

## Read a feed

```js
// A subreddit's hot posts ('r/' prefix optional; default is r/popular):
const posts = await ctx.data.feed({ provider: 'reddit', channel: 'r/wallstreetbets', limit: 25 })

// Site-wide keyword search, newest first:
const posts = await ctx.data.feed({ provider: 'reddit', query: 'nvidia earnings' })
```

Endpoints used (public, keyless):

```
GET https://www.reddit.com/r/<subreddit>/hot.json?limit=<n>&raw_json=1
GET https://www.reddit.com/search.json?q=<query>&limit=<n>&sort=new&raw_json=1
```

- Each `SocialPost`: `id` = post id, `channel` = `r/<subreddit>`, `text` = title +
  selftext, `metrics.likes` = upvotes, `metrics.replies` = comment count, `url` = the
  comments permalink, `media[0]` = the thumbnail when it is a real image URL.
- `createdAt` = `created_utc` (already unix seconds).

## Limits

- A listing page caps at 100 posts.
- Unauthenticated JSON reads are rate-limited by Reddit (roughly tens of requests per
  minute per IP) — the proxy's short cache absorbs dashboard-scale polling; poll a feed
  widget at ≥30s intervals.
- Quarantined/private subreddits and some NSFW content are not served keyless.
