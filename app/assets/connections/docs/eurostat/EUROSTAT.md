# Eurostat

Official statistics of the European Union. Official API of ec.europa.eu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `unemployment` — Monthly unemployment rate (%) of an EU country, last 6 months.

```
GET https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/une_rt_m?geo={country}&sex=T&age=TOTAL&s_adj=SA&unit=PC_ACT&lastTimePeriod=6
```

- `country` (required) — EU country code. e.g. `ES`

```js
const res = await ctx.data.http({ url: `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/une_rt_m?geo=${encodeURIComponent('ES')}&sex=T&age=TOTAL&s_adj=SA&unit=PC_ACT&lastTimePeriod=6`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "version": "2.0",
 "class": "dataset",
 "label": "Unemployment by sex and age - monthly data",
 "source": "ESTAT",
 "updated": "2026-12-02T11:00:00+0100",
 "value": {
  "0": 10.2,
  "1": 10.2,
  "2": 10.2,
  "3": 10.2,
  "4": 10.3,
  "5": 10.3
 },
 "id": [
  "freq"
 ],
 "size": [
  1
 ],
 "dimension": {
  "freq": {
   "label": "Time frequency",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "s_adj": {
   "label": "Seasonal adjustment",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "age": {
   "label": "Age class",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "unit": {
   "label": "Unit of measure",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "sex": {
   "label": "Sex",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "geo": {
   "label": "Geopolitical entity (reporting)",
   "category": {
    "ind
…
```

### `inflation` — Annual inflation (HICP, %) of an EU country, last 6 months.

```
GET https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_manr?geo={country}&coicop=CP00&lastTimePeriod=6
```

- `country` (required) — EU country code. e.g. `ES`

```js
const res = await ctx.data.http({ url: `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_manr?geo=${encodeURIComponent('ES')}&coicop=CP00&lastTimePeriod=6`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "version": "2.0",
 "class": "dataset",
 "label": "HICP - monthly data (annual rate of change) (1997-2025)",
 "source": "ESTAT",
 "updated": "2026-02-06T23:00:00+0100",
 "value": {
  "0": 2.7,
  "1": 2.7,
  "2": 3,
  "3": 3.2,
  "4": 3.2,
  "5": 3
 },
 "id": [
  "freq"
 ],
 "size": [
  1
 ],
 "dimension": {
  "freq": {
   "label": "Time frequency",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "unit": {
   "label": "Unit of measure",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "coicop": {
   "label": "Classification of individual consumption by purpose (COICOP)",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "geo": {
   "label": "Geopolitical entity (reporting)",
   "category": {
    "index": "…",
    "label": "…"
   }
  },
  "time": {
   "label": "Time",
   "category": {
    "index": "…",
    "label": "…"
   }
  }
 },
 "extension
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
