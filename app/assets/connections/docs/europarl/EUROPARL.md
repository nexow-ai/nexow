# Parlamento Europeo

MEPs and open data from the European Parliament. Official API of europarl.europa.eu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `meps` — Current Members of the European Parliament.

```
GET https://data.europarl.europa.eu/api/v2/meps/show-current?format=application%2Fld%2Bjson&offset=0&limit=50
```

```js
const res = await ctx.data.http({ url: `https://data.europarl.europa.eu/api/v2/meps/show-current?format=application%2Fld%2Bjson&offset=0&limit=50`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "id": "person/1294",
   "type": "Person",
   "identifier": "1294",
   "label": "Elio DI RUPO",
   "familyName": "Di Rupo",
   "givenName": "Elio",
   "sortLabel": "DIRUPO",
   "api:country-of-representation": "BE",
   "api:political-group": "S&D"
  }
 ],
 "@context": [
  {
   "data": "@graph",
   "@base": "https://data.europarl.europa.eu/"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
