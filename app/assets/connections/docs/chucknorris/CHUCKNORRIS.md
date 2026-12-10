# Chuck Norris facts

A random Chuck Norris fact from chucknorris.io. Official API of chucknorris.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `fact` — A random Chuck Norris fact.

```
GET https://api.chucknorris.io/jokes/random
```

```js
const res = await ctx.data.http({ url: `https://api.chucknorris.io/jokes/random`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "categories": [],
 "created_at": "2020-01-05 13:42:28.420821",
 "icon_url": "https://api.chucknorris.io/img/avatar/chuck-norris.png",
 "id": "STQKqvcKQWq1KABYHZhCLQ",
 "updated_at": "2020-01-05 13:42:28.420821",
 "url": "https://api.chucknorris.io/jokes/STQKqvcKQWq1KABYHZhCLQ",
 "value": "Chuck Norris once stold a can of beer, pissed in it and s…"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
