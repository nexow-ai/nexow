# Newton

Solves derivatives, integrals and simplifications. Official API of newton.vercel.app.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `math` — Run a math operation (simplify, factor, derive, integrate, zeroes) on an expression.

```
GET https://newton.vercel.app/api/v2/{operation}/{expression}
```

- `operation` (required) — Operation. e.g. `derive`
- `expression` (required) — Expression. e.g. `x^2+2x`

```js
const res = await ctx.data.http({ url: `https://newton.vercel.app/api/v2/${encodeURIComponent('derive')}/${encodeURIComponent('x^2+2x')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "operation": "derive",
 "expression": "x^2+2x",
 "result": "2 x + 2"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
