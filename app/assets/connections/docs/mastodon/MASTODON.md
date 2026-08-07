# Mastodon

Federated social network read through the **public Mastodon REST API** of one chosen
instance (default **mastodon.social**). A **SOCIAL** connector: it serves a **feed of
statuses** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

> **The default feed is trends, not the public timeline.**
> `/api/v1/timelines/public` is the obvious choice and the one most examples show, but
> verified 2026-07-29 both mastodon.social and mastodon.online answer it with **422**
> `{"error":"This method requires an authenticated user"}` — recent Mastodon releases
> gate unauthenticated timeline reads by default. `/api/v1/trends/statuses` is still
> public, returns the same status shape, and is a better "what's happening here" feed.

## Connect

**Keyless** — no credential. Optionally store an **instance** (e.g. `hachyderm.io`) —
that instance answers every read for the connection; add several connections to read
several instances. Reads go through the shared open-HTTP proxy
(`/api/connections/http`), which also caches briefly.

## Read a feed

```js
// What's trending on the instance:
const posts = await ctx.data.feed({ provider: 'mastodon', limit: 20 })

// A hashtag timeline ('#' optional):
const posts = await ctx.data.feed({ provider: 'mastodon', query: '#fintech' })

// One account's posts — local ('@user') or remote ('@user@other.instance'):
const posts = await ctx.data.feed({ provider: 'mastodon', channel: '@Mastodon' })
```

Endpoints used (public, keyless, per instance):

```
GET https://<instance>/api/v1/trends/statuses?limit=<n>
GET https://<instance>/api/v1/timelines/tag/<tag>?limit=<n>
GET https://<instance>/api/v1/accounts/lookup?acct=<acct>       → account id
GET https://<instance>/api/v1/accounts/<id>/statuses?limit=<n>&exclude_replies=true
```

- **`query` wins over `channel`.** The account path runs only when a `channel` is set *and*
  no `query` is — passing both gives you the hashtag timeline. Pass exactly one.
- Status bodies arrive as HTML; the adapter strips tags/entities to plain text.
- A boost maps to the **boosted** status's text/author (keyed by the outer status id).
- Each `SocialPost`: `id` = the status id, `author` = `display_name` (falling back to
  username), `handle` = `acct` (bare for local, `user@instance` for remote), `url` = the
  status's own `url` on its origin instance, `metrics` = favourites/replies/boosts,
  `media` = attachment previews.
- Never populated for Mastodon: `channel`.

## Limits

- `limit` defaults to **20** and caps at **40** statuses per page.
- Some instances also gate `/trends` or hashtag reads — the connect-time check catches
  that; pick another instance (mastodon.social works).
