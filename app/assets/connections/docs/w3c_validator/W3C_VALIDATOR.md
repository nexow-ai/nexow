# W3C Validator

HTML errors of a page from the official W3C validator. Official API of validator.w3.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `check` — Validate a page.

```
GET https://validator.w3.org/nu/?doc={url}&out=json
```

- `url` (required) — Full URL. e.g. `https://example.com`

```js
const res = await ctx.data.http({ url: `https://validator.w3.org/nu/?doc=${encodeURIComponent('https://example.com')}&out=json`, headers: {"User-Agent":"Jarvis/1.0 (desktop assistant)"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "url": "https://example.com",
 "version": "26.12.10",
 "messages": []
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
