# PubMed

Biomedical literature from the NIH. Official API of pubmed.ncbi.nlm.nih.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — PubMed article ids matching the text (use summary for details).

```
GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term={query}&retmax=8&retmode=json&sort=relevance
```

- `query` (required) — Search text. e.g. `intermittent fasting`

```js
const res = await ctx.data.http({ url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent('intermittent fasting')}&retmax=8&retmode=json&sort=relevance`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "header": {
  "type": "esearch",
  "version": "0.3"
 },
 "esearchresult": {
  "count": "3871",
  "retmax": "8",
  "retstart": "0",
  "idlist": [
   "38955141"
  ],
  "translationset": [
   {
    "from": "…",
    "to": "…"
   }
  ],
  "querytranslation": "\"intermittent fasting\"[MeSH Terms] OR (\"intermittent\"[All…"
 }
}
```

### `summary` — Title, journal and date of PubMed ids (comma separated).

```
GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={ids}&retmode=json
```

- `ids` (required) — PubMed ids. e.g. `33301246`

```js
const res = await ctx.data.http({ url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent('33301246')}&retmode=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "header": {
  "type": "esummary",
  "version": "0.3"
 },
 "result": {
  "33301246": {
   "uid": "33301246",
   "pubdate": "2020 Dec 31",
   "epubdate": "2020 Dec 10",
   "source": "N Engl J Med",
   "authors": [
    "…"
   ],
   "lastauthor": "Gruber WC",
   "title": "Safety and Efficacy of the BNT162b2 mRNA Covid-19 Vaccine.",
   "sorttitle": "safety and efficacy of the bnt162b2 mrna covid 19 vaccine",
   "volume": "383",
   "issue": "27",
   "pages": "2603-2615",
   "lang": [
    "…"
   ],
   "nlmuniqueid": "0255562",
   "issn": "0028-4793"
  },
  "uids": [
   "33301246"
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
