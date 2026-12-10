# Transport for London

London Underground and transport status. Official API of tfl.gov.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `tube_status` — Status of every Tube line.

```
GET https://api.tfl.gov.uk/Line/Mode/tube/Status
```

```js
const res = await ctx.data.http({ url: `https://api.tfl.gov.uk/Line/Mode/tube/Status`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "$type": "Tfl.Api.Presentation.Entities.Line, Tfl.Api.Presentation.…",
  "id": "bakerloo",
  "name": "Bakerloo",
  "modeName": "tube",
  "disruptions": [],
  "created": "2026-12-02T11:19:57.767Z",
  "modified": "2026-12-02T11:19:57.767Z",
  "lineStatuses": [
   {
    "$type": "…",
    "id": "…",
    "statusSeverity": "…",
    "statusSeverityDescription": "…",
    "created": "…",
    "validityPeriods": "…"
   }
  ],
  "routeSections": [],
  "serviceTypes": [
   {
    "$type": "…",
    "name": "…",
    "uri": "…"
   }
  ],
  "crowding": {
   "$type": "Tfl.Api.Presentation.Entities.Crowding, Tfl.Api.Presentat…"
  }
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
