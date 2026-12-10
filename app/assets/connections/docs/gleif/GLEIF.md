# GLEIF (LEI)

Global Legal Entity Identifier (LEI) register: legal name, country and parent. Official API of gleif.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Find legal entities by name.

```
GET https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]={query}&page[size]=10
```

- `query` (required) — Search text. e.g. `INDUSTRIA DE DISEÑO TEXTIL`

```js
const res = await ctx.data.http({ url: `https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=${encodeURIComponent('INDUSTRIA DE DISEÑO TEXTIL')}&page[size]=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meta": {
  "goldenCopy": {
   "publishDate": "2026-12-10T00:00:00Z"
  },
  "pagination": {
   "currentPage": 1,
   "perPage": 10,
   "from": 1,
   "to": 2,
   "total": 2,
   "lastPage": 1
  }
 },
 "links": {
  "first": "https://api.gleif.org/api/v1/lei-records?filter%5Bentity.…",
  "last": "https://api.gleif.org/api/v1/lei-records?filter%5Bentity.…"
 },
 "data": [
  {
   "type": "lei-records",
   "id": "549300TTCXZOGZM2EY83",
   "attributes": {
    "lei": "…",
    "entity": "…",
    "registration": "…",
    "bic": "…",
    "mic": "…",
    "ocid": "…",
    "qcc": "…",
    "gem": "…",
    "permid": "…",
    "openSupplyHub": "…",
    "spglobal": "…",
    "conformityFlag": "…"
   },
   "relationships": {
    "managing-lou": "…",
    "lei-issuer": "…",
    "field-modifications": "…",
    "direct-parent": "…",
    "ultimate-parent": "…",
    "direct-children": "…",
    "isins": "…"
   },
 
…
```

### `lei` — One entity by LEI code.

```
GET https://api.gleif.org/api/v1/lei-records/{lei}
```

- `lei` (required) — LEI code. e.g. `254900OCAS6YRHDIV992`

```js
const res = await ctx.data.http({ url: `https://api.gleif.org/api/v1/lei-records/${encodeURIComponent('254900OCAS6YRHDIV992')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meta": {
  "goldenCopy": {
   "publishDate": "2026-12-10T00:00:00Z"
  }
 },
 "data": {
  "type": "lei-records",
  "id": "254900OCAS6YRHDIV992",
  "attributes": {
   "lei": "254900OCAS6YRHDIV992",
   "entity": {
    "legalName": "…",
    "otherNames": "…",
    "transliteratedOtherNames": "…",
    "legalAddress": "…",
    "headquartersAddress": "…",
    "registeredAt": "…",
    "registeredAs": "…",
    "jurisdiction": "…",
    "category": "…",
    "legalForm": "…",
    "associatedEntity": "…",
    "status": "…",
    "expiration": "…",
    "successorEntity": "…"
   },
   "registration": {
    "initialRegistrationDate": "…",
    "lastUpdateDate": "…",
    "status": "…",
    "nextRenewalDate": "…",
    "managingLou": "…",
    "corroborationLevel": "…",
    "validatedAt": "…",
    "validatedAs": "…",
    "otherValidationAuthorities": "…"
   },
   "bic": null,
   "mic": null,
   "ocid": "gb
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
