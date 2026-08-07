# Firecrawl

Scrape-to-markdown API for LLM pipelines (`docs.firecrawl.dev`). Firecrawl's
own infrastructure fetches the target page (renders JS, follows redirects)
and hands back already-scraped content.

## Auth

- **API key**, from `https://www.firecrawl.dev/app`.
- No connect-time `validate()` — the API is POST + Bearer-header auth (the
  GET-only open-HTTP proxy can't probe it), and a real scrape spends the
  user's own plan credits, which isn't worth paying just to confirm a key is
  well-formed.

## Routing

Proxy-only, via `server/api/connections/firecrawl.post.ts` →
`server/utils/firecrawl.ts`. The upstream host is **fixed** in code
(`https://api.firecrawl.dev/v2/scrape`) — unlike Custom API/ClickHouse, this
route carries no SSRF host-validation machinery, because the widget never
supplies the host, only the target `url` to scrape (which Firecrawl's own
servers fetch, wherever they choose to reach).

## What it does / method exposed

Widgets call **`ctx.data.scrape({ url, provider: 'firecrawl', formats?, onlyMainContent? })`** — never `history()`/`subscribe()` (both throw immediately, pointing the caller at `scrape()`).

- `url` — required, must be a full `https://` URL.
- `formats` — array from `'markdown'` (default), `'html'`, `'links'`.
  Firecrawl's other formats (`screenshot`, `json`, `actions`, `pdf`) are
  **not** in the allow-list and are silently dropped
  (`sanitizeFirecrawlFormats`); an empty/invalid list falls back to
  `['markdown']`.
- `onlyMainContent` — defaults `true` (strips nav/ads/boilerplate).

Returns `ScrapeResult`:

```ts
{
  provider: 'firecrawl',
  url: string,          // final URL after redirect (metadata.url / sourceURL / the requested url)
  title?: string,
  description?: string,
  markdown?: string,    // present when 'markdown' requested (the default)
  html?: string,        // present only when 'html' explicitly requested
  links?: string[]      // present only when 'links' explicitly requested
}
```

`title`/`description` sometimes arrive from Firecrawl as an array (multiple
`<title>`-like tags on the page) — the adapter takes the first, like a
browser tab does.

## Gotchas

- **Throws on failure** (bad URL, page timeout, key out of quota) rather
  than returning a status — this is different from `ctx.data.http()`'s
  returned-status pattern. Catch it and render a real message.
- Firecrawl failure bodies are `{ success: false, error }`; common codes: 400
  bad params, 401 bad key, 402 payment required, 404, 408 page-load timeout,
  429 rate limit, 5xx upstream error. The adapter surfaces the upstream
  `error`/`message` text (truncated to 300 chars) as the thrown error.
- `markdown`/`html` are capped at 300,000 characters and `links` at 500
  entries server-side, to protect the postMessage bridge and widget memory
  — a very large page will come back truncated, not rejected.
- Each call spends the user's own Firecrawl plan quota — scrape once per
  page the user asks about, not on a polling interval.
