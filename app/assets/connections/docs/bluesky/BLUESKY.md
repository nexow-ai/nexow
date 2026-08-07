# Bluesky

Open social network read through the **public Bluesky AppView**
(`public.api.bsky.app`), which serves the `app.bsky.*` read endpoints without
authentication. A **SOCIAL** connector: it serves a **feed of posts**
(`SocialPost[]`), not candles — a widget reads it with `ctx.data.feed(...)`, never
`history()`/`subscribe()`.

## Connect

**Keyless** — no credential. Optionally store a **default handle** so feed calls can
omit `channel`. Reads go through the shared open-HTTP proxy
(`/api/connections/http`), which also caches briefly.

## Read a feed

```js
// The Discover ("what's hot") feed:
const posts = await ctx.data.feed({ provider: 'bluesky', limit: 25 })

// One account's posts ('@' optional; a bare name gets '.bsky.social' appended):
const posts = await ctx.data.feed({ provider: 'bluesky', channel: 'bloomberg.com' })
```

Endpoints used (public, keyless):

```
GET https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?feed=<discover-generator>&limit=<n>
GET https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=<handle>&limit=<n>&filter=posts_no_replies
```

> **No keyword search.** `app.bsky.feed.searchPosts` is not in the public AppView's
> unauthenticated set — verified 2026-07-29, it answers **403** whatever User-Agent you
> send, while `getFeed` and `getAuthorFeed` answer 200. Passing a `query` therefore
> fails fast with that explanation instead of surfacing a bare upstream 403. For
> mentions of a term, follow the accounts that post it (`channel`) or use a search-
> capable venue (X, Reddit, YouTube).

- `channel` accepts a full handle (`name.bsky.social`, custom domains like
  `bloomberg.com`) or a `did:` — a bare name is assumed to be on `.bsky.social`.
  A leading `@` is stripped.
- A `query` is refused **before** anything else, so passing `query` together with a
  `channel` still throws — never combine them.
- Each `SocialPost`: `id` = the post's AT-URI, `author` = display name (falling back to
  the handle), `handle` = author handle, `text` = the record text, `metrics` =
  likes/replies/reposts, `url` = the bsky.app permalink, `media` = embedded image
  thumbnails.
- Never populated for Bluesky: `channel`.

## Limits

- `limit` defaults to **25** and caps at **100**.
- Only public content is visible (the AppView serves no private/muted views keyless).
