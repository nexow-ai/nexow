# arXiv

Preprints in physics, maths, computer science and more. Official API of arxiv.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search arXiv preprints (title, summary, link).

```
GET https://export.arxiv.org/api/query?search_query=all:{query}&max_results=8&sortBy=submittedDate
```

- `query` (required) — Search text. e.g. `quantum computing`

```js
const res = await ctx.data.http({ url: `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent('quantum computing')}&max_results=8&sortBy=submittedDate`, as: 'text', cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.text
```

Response (live sample, 2026-12-10, values truncated):

```
<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <id>https://arxiv.org/api/t8Es6PWNJsYndDDBm/g3hEPB6uk</id>
  <title>arXiv Query: search_query=all:quantum OR all:com
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
