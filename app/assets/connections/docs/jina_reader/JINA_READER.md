# Jina Reader

Reads any web page and returns it as clean text. Official API of jina.ai.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `read` — Clean readable text (markdown) of any public web page.

```
GET https://r.jina.ai/{url}
```

- `url` (required) — Full address of the page. e.g. `https://example.com`

```js
const res = await ctx.data.http({ url: `https://r.jina.ai/${encodeURIComponent('https://example.com')}`, as: 'text', cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.text
```

Response (live sample, 2026-12-10, values truncated):

```
Title: Example Domain

URL Source: https://example.com/

Published Time: Tue, 08 Dec 2026 17:44:48 GMT

Warning: This page maybe not yet fully loaded, consider explicitly specify a timeout.
Warning: This is a cached snapshot of the original page, consider retry with caching opt-out.

Markdown Conten
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
