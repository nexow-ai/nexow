# Launch Library 2

Upcoming rocket launches worldwide. Official API of thespacedevs.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `upcoming` — Next rocket launches (name, provider, date, pad).

```
GET https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=8&mode=list
```

```js
const res = await ctx.data.http({ url: `https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=8&mode=list`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 476,
 "next": "https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=…",
 "previous": null,
 "results": [
  {
   "id": "269aaac7-1875-4fd8-88df-dadfdea16c50",
   "url": "https://ll.thespacedevs.com/2.2.0/launch/269aaac7-1875-4f…",
   "slug": "long-march-4b-yaogan-56-22-to-27",
   "name": "Long March 4B | Yaogan 56-22 to 27",
   "status": {
    "id": "…",
    "name": "…",
    "abbrev": "…",
    "description": "…"
   },
   "last_updated": "2026-12-10T00:11:57Z",
   "net": "2026-12-09T23:27:00Z",
   "net_precision": {
    "id": "…",
    "name": "…",
    "abbrev": "…",
    "description": "…"
   },
   "window_end": "2026-12-09T23:41:00Z",
   "window_start": "2026-12-09T23:19:00Z",
   "lsp_name": "China Aerospace Science and Technology Corporation",
   "mission": "Yaogan 56-22 to 27",
   "mission_type": "Government/Top Secret",
   "pad": "Launch Area 94 (SLS-2 / 603)"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
