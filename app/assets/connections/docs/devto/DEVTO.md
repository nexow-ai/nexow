# DEV Community (DEV.to)

Developer community read through the **public Forem API v1**. A **SOCIAL**
connector: it serves a **feed of articles** (`SocialPost[]`), not candles — a widget
reads it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

**Keyless** — no credential. Optionally store a **default author** so feed calls can
omit `channel`. (A Forem API key only unlocks a user's own drafts and publishing,
which this read-only connector does not touch.) Reads go through the shared
open-HTTP proxy (`/api/connections/http`), which also caches briefly.

## Read a feed

```js
// The latest published articles:
const posts = await ctx.data.feed({ provider: 'devto', limit: 25 })

// One tag ('#' optional, case-insensitive):
const posts = await ctx.data.feed({ provider: 'devto', query: 'rust' })

// One author:
const posts = await ctx.data.feed({ provider: 'devto', channel: 'ben' })
```

Endpoints used (public, keyless):

```
GET https://dev.to/api/articles?per_page=<n>
GET https://dev.to/api/articles?per_page=<n>&tag=<tag>
GET https://dev.to/api/articles?per_page=<n>&username=<user>
```

> **`query` is a TAG, not full text.** The public API exposes no full-text search —
> only `tag=`, `username=` and `top=` filters — so a query is normalized (lowercased,
> `#` stripped) and matched as a tag. `query: 'rust'` works; `query: 'how do I use
> rust traits'` will not match anything.

- **Precedence:** `query` (tag) wins over `channel` (author), which wins over the latest
  feed. There is no "this author's posts about this tag" — pass at most one.
- Each `SocialPost`: `id` = the article id, `author` = the user's display name (falling
  back to username), `handle` = author username, `channel` = `#<first tag>`,
  `text` = title + `\n\n` + description + `\n\n` + `#tag` list, `createdAt` =
  `published_at`, `url` = the dev.to article URL, `metrics.likes` = public reactions,
  `metrics.replies` = comments, `media[0]` = the cover image (often `null` — guard it).

## Limits

- `limit` defaults to **25** and caps at **100** articles (`per_page`).
- Unauthenticated reads are rate-limited per IP; the proxy's short cache absorbs
  dashboard-scale polling.
- Only published, public articles are visible.
