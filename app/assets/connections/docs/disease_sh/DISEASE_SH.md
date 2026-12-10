# disease.sh

Open epidemic data by country. Official API of disease.sh.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `covid_country` — COVID-19 totals of a country.

```
GET https://disease.sh/v3/covid-19/countries/{country}
```

- `country` (required) — Country. e.g. `spain`

```js
const res = await ctx.data.http({ url: `https://disease.sh/v3/covid-19/countries/${encodeURIComponent('spain')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "updated": 1796900376782,
 "country": "Spain",
 "countryInfo": {
  "_id": 724,
  "iso2": "ES",
  "iso3": "ESP",
  "lat": 40,
  "long": -4,
  "flag": "https://disease.sh/assets/img/flags/es.png"
 },
 "cases": 13914811,
 "todayCases": 0,
 "deaths": 121760,
 "todayDeaths": 0,
 "recovered": 13762417,
 "todayRecovered": 0,
 "active": 30634,
 "critical": 231,
 "casesPerOneMillion": 297840,
 "deathsPerOneMillion": 2606,
 "tests": 471036328
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
