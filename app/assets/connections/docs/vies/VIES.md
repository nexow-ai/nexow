# VIES (NIF-IVA UE)

Check whether an EU VAT number is valid and whose it is. Official API of ec.europa.eu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `check` — Validate an EU VAT number.

```
GET https://ec.europa.eu/taxation_customs/vies/rest-api/ms/{country}/vat/{number}
```

- `country` (required) — Country code. e.g. `ES`
- `number` (required) — VAT number without the country code. e.g. `A15075062`

```js
const res = await ctx.data.http({ url: `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${encodeURIComponent('ES')}/vat/${encodeURIComponent('A15075062')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "isValid": true,
 "requestDate": "2026-12-10T11:07:35.919Z",
 "userError": "VALID",
 "name": "---",
 "address": "---",
 "requestIdentifier": "",
 "originalVatNumber": "A15075062",
 "vatNumber": "A15075062",
 "viesApproximate": {
  "matchName": 3,
  "matchStreet": 3,
  "matchPostalCode": 3,
  "matchCity": 3,
  "matchCompanyType": 3
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
