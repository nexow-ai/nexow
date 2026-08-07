# Wikipedia

**Keyless** encyclopedia lookups through the Wikimedia REST APIs — page summaries, search,
"on this day", random articles, any language edition. An **OPEN-DATA** venue: a widget reads
it with `ctx.data.http({ url })` only.

## Endpoints

```
GET https://en.wikipedia.org/api/rest_v1/page/summary/<Title>          (one page's summary card)
GET https://en.wikipedia.org/w/rest.php/v1/search/page?q=<query>&limit=5   (full-text search)
GET https://en.wikipedia.org/api/rest_v1/feed/onthisday/<type>/<MM>/<DD>   (type ∈ events|births|deaths|holidays|all)
GET https://en.wikipedia.org/api/rest_v1/page/random/summary           (a random article)
```

Swap `en.` for any language edition (`es.`, `de.`, `fr.`, …) — same paths, localized content.

## Response shapes

```json
// page/summary/<Title>:
{ "title": "Alan Turing", "description": "English computer scientist (1912–1954)",
  "extract": "Alan Mathison Turing was…", 
  "thumbnail": { "source": "https://upload.wikimedia.org/…/320px-….jpg", "width": 320, "height": 240 },
  "originalimage": { "source": "…" },
  "content_urls": { "desktop": { "page": "https://en.wikipedia.org/wiki/Alan_Turing" } },
  "coordinates": { "lat": 51.99, "lon": 0.74 } }

// w/rest.php/v1/search/page:
{ "pages": [ { "id": 1208, "key": "Alan_Turing", "title": "Alan Turing",
               "description": "…", "thumbnail": { "url": "//upload.wikimedia.org/…" } } ] }

// feed/onthisday/events/08/07:
{ "events": [ { "year": 1947, "text": "Thor Heyerdahl's Kon-Tiki…", "pages": [ { "title": "…", "…": "…" } ] } ] }
```

## Gotchas

- **Title encoding**: spaces become underscores and the title is URL-encoded —
  `encodeURIComponent(title.replace(/ /g, '_'))`. An unknown title answers **404** (returned
  by ctx.data.http, not thrown) — branch on `status` and offer search instead.
- The natural flow for "look something up": search first (`w/rest.php/v1/search/page`), take
  `pages[0].key`, then fetch `page/summary/<key>`.
- Search results also carry an `excerpt`, which is **HTML** — it wraps matches in
  `<span class="searchmatch">`. Render `description` for plain text, or strip the tags
  before inserting `excerpt` as text.
- `page/random/summary` answers a **303** to the drawn article's summary URL; the proxy
  follows that one hop for you, so `status` is 200 and `data` is an ordinary summary.
- `thumbnail`/`coordinates`/`description` are **optional** — guard every one. Search
  thumbnails use protocol-relative `//upload…` URLs — prefix `https:` before use.
- Images MUST go through `ctx.image(url)` — a raw `<img src>` to upload.wikimedia.org is
  CSP-blocked and renders broken.
- `extract` is plain text (use it); `extract_html` is sanitized HTML — if you inject it,
  do so as-is, never concatenated into other markup.

## Limits

Keyless; Wikimedia asks for modest request rates — cache summaries (`cacheSeconds: 300`)
and never poll (the content is an encyclopedia, not a feed).
