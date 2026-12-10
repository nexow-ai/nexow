# Apple Music / iTunes

Songs, albums, podcasts and apps from Apple's catalog. Official API of apple.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search the iTunes catalog (media: music, podcast, movie, software, ebook).

```
GET https://itunes.apple.com/search?term={query}&media={media}&limit=8&country=es
```

- `query` (required) — Search text. e.g. `Bad Bunny`
- `media` (default `music`) — Media type. e.g. `music`

```js
const res = await ctx.data.http({ url: `https://itunes.apple.com/search?term=${encodeURIComponent('Bad Bunny')}&media=${encodeURIComponent('music')}&limit=8&country=es`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "resultCount": 9,
 "results": [
  {
   "wrapperType": "track",
   "kind": "song",
   "artistId": 1126808565,
   "collectionId": 1787022393,
   "trackId": 1787022572,
   "artistName": "Bad Bunny",
   "collectionName": "DeBÍ TiRAR MáS FOToS",
   "trackName": "NUEVAYoL",
   "collectionCensoredName": "DeBÍ TiRAR MáS FOToS",
   "trackCensoredName": "NUEVAYoL",
   "artistViewUrl": "https://music.apple.com/es/artist/bad-bunny/1126808565?uo=4",
   "collectionViewUrl": "https://music.apple.com/es/album/nuevayol/1787022393?i=17…",
   "trackViewUrl": "https://music.apple.com/es/album/nuevayol/1787022393?i=17…",
   "previewUrl": "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPre…"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
