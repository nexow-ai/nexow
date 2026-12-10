# NHTSA vPIC

Decode a VIN into make, model, year and specs, and list a make's models. Official API of nhtsa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `decode` — Make, model, year and specs from a VIN.

```
GET https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{vin}?format=json
```

- `vin` (required) — VIN (partial allowed). e.g. `5UXWX7C5*BA`

```js
const res = await ctx.data.http({ url: `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent('5UXWX7C5*BA')}?format=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "Count": 1,
 "Message": "Results returned successfully. NOTE: Any missing decoded …",
 "SearchCriteria": "VIN(s): 5UXWX7C5*BA",
 "Results": [
  {
   "ABS": "",
   "ActiveSafetySysNote": "",
   "AdaptiveCruiseControl": "",
   "AdaptiveDrivingBeam": "",
   "AdaptiveHeadlights": "",
   "AdditionalErrorText": "",
   "AirBagLocCurtain": "",
   "AirBagLocFront": "1st Row (Driver and Passenger)",
   "AirBagLocKnee": "",
   "AirBagLocSeatCushion": "",
   "AirBagLocSide": "1st Row (Driver and Passenger)",
   "AutoReverseSystem": "",
   "AutomaticPedestrianAlertingSound": "",
   "AxleConfiguration": ""
  }
 ]
}
```

### `models` — Models of a make.

```
GET https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMake/{make}?format=json
```

- `make` (required) — Make. e.g. `seat`

```js
const res = await ctx.data.http({ url: `https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMake/${encodeURIComponent('seat')}?format=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "Count": 2,
 "Message": "Response returned successfully",
 "SearchCriteria": "Make:seat",
 "Results": [
  {
   "Make_ID": 3049,
   "Make_Name": "SEATTLE TINY HOMES",
   "Model_ID": 7071,
   "Model_Name": "SEATTLE TINY HOMES"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
