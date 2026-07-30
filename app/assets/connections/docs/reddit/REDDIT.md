# Reddit

Community discussion platform read through the **Reddit listing API**. A **SOCIAL**
connector: it serves a **feed of posts** (`SocialPost[]`), not candles — a widget reads
it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **Client ID + Client Secret** (both required) — create an app at
  [reddit.com/prefs/apps](https://www.reddit.com/prefs/apps). Pick the **script** or
  **installed app** type; the Client ID is the string under the app name, the Secret is
  the `secret` field. Free.
- **Default subreddit** (optional) — used when a feed call passes no `channel`.

> **Why a key is needed.** The public JSON listings every Reddit tutorial starts with
> (`www.reddit.com/r/<sub>/hot.json`) no longer work for apps: verified 2026-07-29 they
> answer **403** for generic clients whatever User-Agent you send, and the `.rss`
> fallback **429s after a handful of requests per IP** — and datacenter egress (which
> production runs on) is throttled hardest. App-only OAuth is the transport Reddit
> actually supports, and it raises the ceiling to **100 requests/minute**.

Proxy-only: the Secret transits `/api/connections/reddit`, where it is exchanged
server-side for a short-lived app token. Only read listing paths are reachable
(`/r/`, `/search`, `/user/`).

## Read a feed

```js
// A subreddit's hot posts ('r/' prefix optional; default is r/popular):
const posts = await ctx.data.feed({ provider: 'reddit', channel: 'r/wallstreetbets', limit: 25 })

// Site-wide keyword search, newest first:
const posts = await ctx.data.feed({ provider: 'reddit', query: 'nvidia earnings' })
```

Endpoints used (via the proxy, against `oauth.reddit.com`):

```
GET /r/<subreddit>/hot?limit=<n>&raw_json=1
GET /search?q=<query>&limit=<n>&sort=new&type=link&raw_json=1
```

- Each `SocialPost`: `id` = post id, `channel` = `r/<subreddit>`, `text` = title +
  selftext, `metrics.likes` = upvotes, `metrics.replies` = comment count, `url` = the
  comments permalink, `media[0]` = the thumbnail when it is a real image URL.
- `createdAt` = `created_utc` (already unix seconds).

## Limits

- A listing page caps at 100 posts.
- App-only OAuth allows 100 requests/minute per client id; a token is minted per proxy
  call and lives ~1 hour upstream.
- Quarantined and private subreddits stay unreadable — app-only tokens carry no user
  identity.
