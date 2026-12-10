# WordPress.com

Public posts of any WordPress.com or Jetpack blog. Official API of wordpress.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `posts` — Latest posts of a site, optionally searching.

```
GET https://public-api.wordpress.com/rest/v1.1/sites/{site}/posts/?number=10&search={query}&fields=title,URL,date,excerpt
```

- `site` (required) — Site address (blog.example.com). e.g. `en.blog.wordpress.com`
- `query` (default `''`) — Search text. e.g. ``

```js
const res = await ctx.data.http({ url: `https://public-api.wordpress.com/rest/v1.1/sites/${encodeURIComponent('en.blog.wordpress.com')}/posts/?number=10&search=${encodeURIComponent('')}&fields=title,URL,date,excerpt`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "found": 2172,
 "posts": [
  {
   "date": "2026-12-09T22:56:30+00:00",
   "title": "Gift a Website to the Dreamer in Your Life",
   "URL": "https://en.blog.wordpress.com/2026/12/09/gift-a-website/",
   "excerpt": "<p>They have the idea. Give them a year of WordPress.com …"
  }
 ],
 "meta": {
  "links": {
   "counts": "https://public-api.wordpress.com/rest/v1.1/sites/3584907/…"
  },
  "wpcom": true
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
