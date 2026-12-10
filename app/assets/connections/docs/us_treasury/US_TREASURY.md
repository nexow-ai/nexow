# US Treasury Fiscal Data

US public debt and Treasury interest rates. Official API of fiscaldata.treasury.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `debt` — Latest "debt to the penny" records.

```
GET https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page[size]=5
```

```js
const res = await ctx.data.http({ url: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page[size]=5`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "record_date": "2026-12-08",
   "debt_held_public_amt": "33040067186826.02",
   "intragov_hold_amt": "7786433142721.16",
   "tot_pub_debt_out_amt": "40826500329547.18",
   "src_line_nbr": "1",
   "record_fiscal_year": "2027",
   "record_fiscal_quarter": "1",
   "record_calendar_year": "2026",
   "record_calendar_quarter": "4",
   "record_calendar_month": "12",
   "record_calendar_day": "08"
  }
 ],
 "meta": {
  "count": 5,
  "labels": {
   "record_date": "Record Date",
   "debt_held_public_amt": "Debt Held by the Public",
   "intragov_hold_amt": "Intragovernmental Holdings",
   "tot_pub_debt_out_amt": "Total Public Debt Outstanding",
   "src_line_nbr": "Source Line Number",
   "record_fiscal_year": "Fiscal Year",
   "record_fiscal_quarter": "Fiscal Quarter Number",
   "record_calendar_year": "Calendar Year",
   "record_calendar_quarter": "Calendar Quarter Number",
   
…
```

### `rates` — Latest average interest rates on Treasury securities.

```
GET https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=10
```

```js
const res = await ctx.data.http({ url: `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "record_date": "2026-11-30",
   "security_type_desc": "Marketable",
   "security_desc": "Treasury Bills",
   "avg_interest_rate_amt": "4.101",
   "src_line_nbr": "1",
   "record_fiscal_year": "2027",
   "record_fiscal_quarter": "1",
   "record_calendar_year": "2026",
   "record_calendar_quarter": "4",
   "record_calendar_month": "11",
   "record_calendar_day": "30"
  }
 ],
 "meta": {
  "count": 10,
  "labels": {
   "record_date": "Record Date",
   "security_type_desc": "Security Type Description",
   "security_desc": "Security Description",
   "avg_interest_rate_amt": "Average Interest Rate Amount",
   "src_line_nbr": "Source Line Number",
   "record_fiscal_year": "Fiscal Year",
   "record_fiscal_quarter": "Fiscal Quarter Number",
   "record_calendar_year": "Calendar Year",
   "record_calendar_quarter": "Calendar Quarter Number",
   "record_calendar_month": "Calendar 
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
