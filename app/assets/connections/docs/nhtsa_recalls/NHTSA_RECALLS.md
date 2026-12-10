# NHTSA Recalls

US safety recalls for a car make, model and year. Official API of nhtsa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `recalls` — Recalls by make, model and year (US market).

```
GET https://api.nhtsa.gov/recalls/recallsByVehicle?make={make}&model={model}&modelYear={year}
```

- `make` (required) — Make. e.g. `tesla`
- `model` (required) — Model. e.g. `model 3`
- `year` (required) — Year. e.g. `2021`

```js
const res = await ctx.data.http({ url: `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent('tesla')}&model=${encodeURIComponent('model 3')}&modelYear=${encodeURIComponent('2021')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "Count": 22,
 "Message": "Results returned successfully",
 "results": [
  {
   "Manufacturer": "Tesla, Inc.",
   "NHTSACampaignNumber": "22V037000",
   "parkIt": false,
   "parkOutSide": false,
   "overTheAirUpdate": true,
   "ReportReceivedDate": "27/01/2022",
   "Component": "ELECTRICAL SYSTEM:ADAS:AUTONOMOUS/SELF DRIVING:SOFTWARE",
   "Summary": "Tesla, Inc. (Tesla) is recalling certain 2016-2022 Model …",
   "Consequence": "Failing to stop at a stop sign can increase the risk of a…",
   "Remedy": "Tesla will perform an over-the-air (OTA) software update …",
   "Notes": "Owners may also contact the National Highway Traffic Safe…",
   "ModelYear": "2021",
   "Make": "TESLA",
   "Model": "MODEL 3"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
