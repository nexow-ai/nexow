# Lever Postings

Open jobs of any company hiring with Lever. Official API of lever.co.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `jobs` — Open jobs of a company.

```
GET https://api.lever.co/v0/postings/{company}?mode=json&limit=30
```

- `company` (required) — Company name in Lever. e.g. `palantir`

```js
const res = await ctx.data.http({ url: `https://api.lever.co/v0/postings/${encodeURIComponent('palantir')}?mode=json&limit=30`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "additionalPlain": "Palantir is particularly interested in applicants who hav…",
  "additional": "<div>Palantir is particularly interested in applicants wh…",
  "categories": {
   "commitment": "Full-time",
   "location": "Singapore, Singapore",
   "team": "Administrative",
   "allLocations": [
    "…"
   ]
  },
  "createdAt": 1786469891368,
  "descriptionPlain": "A World-Changing Company\n \nPalantir builds the world’s le…",
  "description": "<div><strong><span style=\"font-size: 18px;\">A World-Chang…",
  "id": "6ed76ce8-4156-4b60-b120-403538bd66cd",
  "lists": [
   {
    "text": "…",
    "content": "…"
   }
  ],
  "text": "Administrative Business Partner",
  "country": "SG",
  "workplaceType": "hybrid",
  "opening": "<div><strong><span style=\"font-size: 18px;\">A World-Chang…",
  "openingPlain": "A World-Changing Company\n \nPalantir builds the world’s le…",
  "descriptionBody
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
