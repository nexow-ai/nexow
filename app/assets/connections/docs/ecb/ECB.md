# Banco Central Europeo

ECB reference exchange rates and official interest rates. Official API of ecb.europa.eu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `fx` — Latest daily reference rate of a currency against the euro.

```
GET https://data-api.ecb.europa.eu/service/data/EXR/D.{currency}.EUR.SP00.A?lastNObservations=5&format=jsondata
```

- `currency` (required) — Currency code. e.g. `USD`

```js
const res = await ctx.data.http({ url: `https://data-api.ecb.europa.eu/service/data/EXR/D.${encodeURIComponent('USD')}.EUR.SP00.A?lastNObservations=5&format=jsondata`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "header": {
  "id": "cc1955b7-eb04-4ecf-84e7-5e4392ce01a8",
  "test": false,
  "prepared": "2026-12-10T11:07:46.316+00:00",
  "sender": {
   "id": "ECB"
  }
 },
 "dataSets": [
  {
   "action": "Replace",
   "validFrom": "2026-12-10T11:07:46.316+00:00",
   "series": {
    "0:0:0:0:0": "…"
   }
  }
 ],
 "structure": {
  "links": [
   {
    "title": "…",
    "rel": "…",
    "href": "…"
   }
  ],
  "name": "Exchange Rates",
  "dimensions": {
   "series": [
    "…"
   ],
   "observation": [
    "…"
   ]
  },
  "attributes": {
   "series": [
    "…"
   ],
   "observation": [
    "…"
   ]
  }
 }
}
```

### `rates` — Main refinancing rate history.

```
GET https://data-api.ecb.europa.eu/service/data/FM/B.U2.EUR.4F.KR.MRR_FR.LEV?lastNObservations=5&format=jsondata
```

```js
const res = await ctx.data.http({ url: `https://data-api.ecb.europa.eu/service/data/FM/B.U2.EUR.4F.KR.MRR_FR.LEV?lastNObservations=5&format=jsondata`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "header": {
  "id": "d95822b4-bba2-47d2-a197-99f17b347bc1",
  "test": false,
  "prepared": "2026-12-10T11:07:40.273+00:00",
  "sender": {
   "id": "ECB"
  }
 },
 "dataSets": [
  {
   "action": "Replace",
   "validFrom": "2026-12-10T11:07:40.273+00:00",
   "series": {
    "0:0:0:0:0:0:0": "…"
   }
  }
 ],
 "structure": {
  "links": [
   {
    "title": "…",
    "rel": "…",
    "href": "…"
   }
  ],
  "name": "Financial market data",
  "dimensions": {
   "series": [
    "…"
   ],
   "observation": [
    "…"
   ]
  },
  "attributes": {
   "series": [
    "…"
   ],
   "observation": [
    "…"
   ]
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
