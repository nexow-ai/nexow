# Brønnøysundregistrene

Official Norwegian company register. Official API of brreg.no.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Norwegian companies.

```
GET https://data.brreg.no/enhetsregisteret/api/enheter?navn={query}&size=10
```

- `query` (required) — Search text. e.g. `Equinor`

```js
const res = await ctx.data.http({ url: `https://data.brreg.no/enhetsregisteret/api/enheter?navn=${encodeURIComponent('Equinor')}&size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "_embedded": {
  "enheter": [
   {
    "_links": "…",
    "aktivitet": "…",
    "antallAnsatte": "…",
    "erIKonsern": "…",
    "forretningsadresse": "…",
    "frivilligMvaRegistrertBeskrivelser": "…",
    "harRegistrertAntallAnsatte": "…",
    "historiskeNavn": "…",
    "hjemmeside": "…",
    "institusjonellSektorkode": "…",
    "kapital": "…",
    "konkurs": "…",
    "maalform": "…",
    "naeringskode1": "…"
   }
  ]
 },
 "_links": {
  "first": {
   "href": "https://data.brreg.no/enhetsregisteret/api/enheter?navn=E…"
  },
  "self": {
   "href": "https://data.brreg.no/enhetsregisteret/api/enheter?navn=E…"
  },
  "next": {
   "href": "https://data.brreg.no/enhetsregisteret/api/enheter?navn=E…"
  },
  "last": {
   "href": "https://data.brreg.no/enhetsregisteret/api/enheter?navn=E…"
  }
 },
 "page": {
  "number": 0,
  "size": 10,
  "totalElements": 179,
  "totalPages": 18
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
