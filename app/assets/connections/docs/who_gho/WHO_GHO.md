# OMS (GHO)

World Health Organization global health indicators. Official API of who.int.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `indicators` — Find indicators by name.

```
GET https://ghoapi.azureedge.net/api/Indicator?$filter=contains(IndicatorName,'{query}')
```

- `query` (required) — Search text. e.g. `life expectancy`

```js
const res = await ctx.data.http({ url: `https://ghoapi.azureedge.net/api/Indicator?$filter=contains(IndicatorName,'${encodeURIComponent('life expectancy')}')`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "@odata.context": "https://ghoapi.azureedge.net/api/$metadata#Indicator",
 "value": [
  {
   "IndicatorCode": "WHOSIS_000015",
   "IndicatorName": "Life expectancy at age 60 (years)",
   "Language": "EN"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
