# Hacker News

Tech news community read through the **Algolia HN Search API** (the official
search backend for Hacker News). A **SOCIAL** connector: it serves a **feed of
stories** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

**Keyless** — no credential, nothing to configure. Reads go through the shared
open-HTTP proxy (`/api/connections/http`), which also caches briefly, so many widgets
on the front page make one request.

## Read a feed

```js
// The current front page:
const posts = await ctx.data.feed({ provider: 'hackernews', limit: 25 })

// Keyword story search (by relevance):
const posts = await ctx.data.feed({ provider: 'hackernews', query: 'rust async runtime' })

// One user's latest submissions:
const posts = await ctx.data.feed({ provider: 'hackernews', channel: 'pg' })
```

Endpoints used (public, keyless):

```
GET https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=<n>
GET https://hn.algolia.com/api/v1/search?query=<q>&tags=story&hitsPerPage=<n>
GET https://hn.algolia.com/api/v1/search_by_date?tags=story,author_<user>&hitsPerPage=<n>
```

- Each `SocialPost`: `id` = HN item id, `text` = title (+ the submitted external link on
  a second line), `metrics.likes` = points, `metrics.replies` = comment count, `url` =
  the news.ycombinator.com discussion page.

## Limits

- The API allows 10,000 requests/hour per IP — generous; the proxy cache makes
  dashboard polling a non-issue.
- Only stories are fetched (`tags=story` / `front_page`); comments are not mapped.
