# GDACS

UN and EU global disaster alerts. Official API of gdacs.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `alerts` — Latest global disaster alerts.

```
GET https://www.gdacs.org/xml/rss.xml
```

```js
const res = await ctx.data.http({ url: `https://www.gdacs.org/xml/rss.xml`, as: 'text', cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.text
```

Response (live sample, 2026-12-10, values truncated):

```
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#" xmlns:gdacs="http://www.gdacs.org" xmlns:glide="http://glidenumber.net" xmlns:georss="http://www.georss.org/georss" xmlns:atom="http://www.w3.or
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
