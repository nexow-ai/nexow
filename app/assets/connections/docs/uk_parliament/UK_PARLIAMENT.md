# UK Parliament

Members of the UK Parliament. Official API of parliament.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `members` — Search members by name.

```
GET https://members-api.parliament.uk/api/Members/Search?Name={name}&take=8
```

- `name` (required) — Name. e.g. `Starmer`

```js
const res = await ctx.data.http({ url: `https://members-api.parliament.uk/api/Members/Search?Name=${encodeURIComponent('Starmer')}&take=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "items": [
  {
   "value": {
    "id": "…",
    "nameListAs": "…",
    "nameDisplayAs": "…",
    "nameFullTitle": "…",
    "nameAddressAs": "…",
    "latestParty": "…",
    "gender": "…",
    "latestHouseMembership": "…",
    "thumbnailUrl": "…"
   },
   "links": [
    "…"
   ]
  }
 ],
 "totalResults": 1,
 "resultContext": "",
 "skip": 0,
 "take": 8,
 "links": [
  {
   "rel": "self",
   "href": "/Members/Search?skip=0&take=8",
   "method": "GET"
  }
 ],
 "resultType": "MemberName"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
