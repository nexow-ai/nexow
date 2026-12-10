# xkcd

The latest xkcd comic or any number. Official API of xkcd.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `latest` — Latest xkcd comic (title, image, alt text).

```
GET https://xkcd.com/info.0.json
```

```js
const res = await ctx.data.http({ url: `https://xkcd.com/info.0.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "month": "12",
 "num": 3335,
 "link": "",
 "year": "2026",
 "news": "",
 "safe_title": "Restrictions",
 "transcript": "",
 "alt": "Making them do age verification is silly enough, but the …",
 "img": "https://imgs.xkcd.com/comics/restrictions.png",
 "title": "Restrictions",
 "day": "9"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
