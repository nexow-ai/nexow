# Lemmy

Federated link-aggregator communities — the fediverse's Reddit — read through the
**public Lemmy API (v3)** of one chosen instance (default **lemmy.world**). A
**SOCIAL** connector: it serves a **feed of posts** (`SocialPost[]`), not candles — a
widget reads it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

**Keyless** — no credential. Optionally store an **instance** (e.g. `sh.itjust.works`,
`programming.dev`, `lemmy.ml`) and a **default community**; the instance answers every read
for that connection, so add several connections to read several instances. Reads go
through the shared open-HTTP proxy (`/api/connections/http`), which also caches
briefly.

Instances come and go — `lemm.ee`, for one, shut down and now 301s to `join-lemmy.org`.
An instance is only usable if `https://<host>/api/v3/post/list` answers JSON; the
connect-time check verifies exactly that.

## Read a feed

```js
// The instance's hot posts (federated — content from across the fediverse):
const posts = await ctx.data.feed({ provider: 'lemmy', limit: 25 })

// One community ('c/' optional; federated form 'name@instance' also works):
const posts = await ctx.data.feed({ provider: 'lemmy', channel: 'technology' })

// Keyword post search:
const posts = await ctx.data.feed({ provider: 'lemmy', query: 'bitcoin' })
```

Endpoints used (public, keyless, per instance):

```
GET https://<instance>/api/v3/post/list?limit=<n>&sort=Hot
GET https://<instance>/api/v3/post/list?limit=<n>&sort=Hot&community_name=<name>
GET https://<instance>/api/v3/search?q=<q>&limit=<n>&type_=Posts&sort=New
```

- **Precedence:** `query` wins over `channel`, and `channel` wins over the instance's hot
  list. A search is instance-wide — it is never restricted to the community — so pass at
  most one of the two.
- Both endpoints return the same post-view shape (`{ posts: [{ post, creator,
  community, counts }] }`), so one mapper covers listing and search.
- Each `SocialPost`: `id` = the post id, `author` = `display_name` falling back to `name`,
  `handle` = `name@instance` for federated authors (bare `name` when the actor URL is
  missing), `channel` = `c/<community>`, `text` = title + `\n\n` + body (or the submitted
  link for a link post), `metrics.likes` = `counts.upvotes` **falling back to
  `counts.score`**, `metrics.replies` = comments, `media[0]` = the thumbnail.
- `url` is the post's **`ap_id`** — the canonical ActivityPub permalink, which points
  at the *origin* instance where the discussion actually lives.

## Limits

- `limit` defaults to **25** and caps at **50** posts here (Lemmy allows more, but the
  feed shape doesn't need it).
- Instances are independently operated: some rate-limit aggressively or disable
  unauthenticated reads. The connect-time check catches an instance that won't answer;
  lemmy.world works.
