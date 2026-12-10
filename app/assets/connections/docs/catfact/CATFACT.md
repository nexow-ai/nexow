# Cat Facts

A random cat fact from the Cat Facts API. Official API of catfact.ninja.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `fact` — A random cat fact.

```
GET https://catfact.ninja/fact
```

```js
const res = await ctx.data.http({ url: `https://catfact.ninja/fact`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "fact": "The cat has 500 skeletal muscles (humans have 650).",
 "length": 51
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
