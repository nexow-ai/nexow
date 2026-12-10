# Carbon Intensity

How clean British electricity is right now. Official API of carbonintensity.org.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `now` — Current carbon intensity of the GB grid (gCO2/kWh).

```
GET https://api.carbonintensity.org.uk/intensity
```

```js
const res = await ctx.data.http({ url: `https://api.carbonintensity.org.uk/intensity`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "from": "2026-12-10T10:30Z",
   "to": "2026-12-10T11:00Z",
   "intensity": {
    "forecast": "…",
    "actual": "…",
    "index": "…"
   }
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
