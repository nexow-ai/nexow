# Steam

Steam store games with prices. Official API of steampowered.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search the store.

```
GET https://store.steampowered.com/api/storesearch/?term={query}&cc=es&l=spanish
```

- `query` (required) — Search text. e.g. `Hades`

```js
const res = await ctx.data.http({ url: `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent('Hades')}&cc=es&l=spanish`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "total": 10,
 "items": [
  {
   "type": "app",
   "name": "Hades II",
   "id": 1145350,
   "price": {
    "currency": "…",
    "initial": "…",
    "final": "…"
   },
   "tiny_image": "https://shared.akamai.steamstatic.com/store_item_assets/s…",
   "metascore": "94",
   "platforms": {
    "windows": "…",
    "mac": "…",
    "linux": "…"
   },
   "streamingvideo": false,
   "controller_support": "full"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
