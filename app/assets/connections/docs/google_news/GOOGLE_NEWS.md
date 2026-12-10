# Google News

Search news from every outlet on any topic. Official API of news.google.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — News articles matching the text (title, link, date, source).

```
GET https://news.google.com/rss/search?q={query}&hl={lang}&gl={country}&ceid={country}:{lang}
```

- `query` (required) — Search text. e.g. `inteligencia artificial`
- `lang` (default `es`) — Language. e.g. `es`
- `country` (default `ES`) — Country code. e.g. `ES`

```js
const res = await ctx.data.http({ url: `https://news.google.com/rss/search?q=${encodeURIComponent('inteligencia artificial')}&hl=${encodeURIComponent('es')}&gl=${encodeURIComponent('ES')}&ceid=${encodeURIComponent('ES')}:${encodeURIComponent('es')}`, as: 'text', cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.text
```

Response (live sample, 2026-12-10, values truncated):

```
<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><generator>NFE/5.0</generator><title>"inteligencia artificial" - Google News</title><link>https://news.google.com/search?q=inteligencia+artificial&amp;hl=es&amp;gl=ES&amp;ce
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
