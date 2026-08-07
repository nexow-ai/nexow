# The Guardian Open Platform

**Keyed** (free) news search over The Guardian's article archive — headlines, sections, full
text back to 1999. No candle data of its own — a widget reads it with
`ctx.data.venueGet({ provider: 'guardian', path, params })` only.

## Auth

Free developer key from https://open-platform.theguardian.com/access/ (non-commercial use
only). The Guardian has its **own** server proxy (`server/api/connections/guardian.post.ts`)
that attaches the connected key server-side as the `api-key` query param (note the **hyphen** —
Guardian's own convention, not `api_key`) — a widget never puts the key in `params` itself.

## Endpoints

Call with `ctx.data.venueGet({ provider: 'guardian', path, params })`. Any path is allowed
(the proxy has no fixed prefix — content-id lookups like `/world/2026/aug/07/<slug>` are
arbitrary, not a small fixed set), but the one endpoint that matters is search:

```
path: /search   params: { q?: '<query>', section?: '<id>',
      'order-by'?: 'newest'|'oldest'|'relevance',
      'from-date'?: 'YYYY-MM-DD', 'to-date'?: 'YYYY-MM-DD',
      'page-size'?: 1-200, page?: <n>, 'show-fields'?: 'trailText,thumbnail,bodyText' }
```

`page-size` maxes out at 200. `show-fields` opts into extra per-article fields (thumbnail
image, trail text, full body) — ask for only what you'll render.

## Response shape

```json
{ "response": {
    "status": "ok", "userTier": "developer", "total": 5123,
    "startIndex": 1, "pageSize": 10, "currentPage": 1, "pages": 513, "orderBy": "newest",
    "results": [
      { "id": "world/2026/aug/07/...", "sectionId": "world", "sectionName": "World news",
        "webPublicationDate": "2026-08-07T09:15:00Z",
        "webTitle": "Headline text here",
        "webUrl": "https://www.theguardian.com/world/2026/aug/07/...",
        "apiUrl": "https://content.guardianapis.com/world/2026/aug/07/...",
        "fields": { "trailText": "A short summary...", "thumbnail": "https://media.guim.co.uk/..." } } ] } }
```

- `fields.*` are only present when requested via `show-fields`; every `fields` key is
  otherwise absent, not null — guard before reading.
- `webPublicationDate` is UTC ISO-8601.
- Thumbnail/image URLs must go through `ctx.image(url)` — a raw `<img src>` to an external
  host is CSP-blocked.

## Gotchas & limits

- Free developer tier: **12 calls/second, 5,000 calls/day**, non-commercial projects only.
- `q` supports the platform's own query syntax (`AND`/`OR`/`"exact phrase"`) — a bare
  multi-word string is treated as an implicit AND of terms, not a phrase.
- A bad/missing key answers `{"response":{"status":"error","message":"..."}}` with a non-2xx
  status — branch on `status` before reading `results`.
