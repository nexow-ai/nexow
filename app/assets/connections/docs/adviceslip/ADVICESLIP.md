# Advice Slip

A random piece of advice from the Advice Slip API. Official API of adviceslip.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `advice` — A random advice.

```
GET https://api.adviceslip.com/advice
```

```js
const res = await ctx.data.http({ url: `https://api.adviceslip.com/advice`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "slip": {
  "id": 31,
  "advice": "Never let your Mother cut your hair."
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
