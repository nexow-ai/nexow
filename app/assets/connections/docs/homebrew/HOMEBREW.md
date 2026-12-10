# Homebrew

Homebrew formulae: version and description. Official API of brew.sh.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `formula` — One formula.

```
GET https://formulae.brew.sh/api/formula/{name}.json
```

- `name` (required) — Formula name. e.g. `ffmpeg`

```js
const res = await ctx.data.http({ url: `https://formulae.brew.sh/api/formula/${encodeURIComponent('ffmpeg')}.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "name": "ffmpeg",
 "full_name": "ffmpeg",
 "tap": "homebrew/core",
 "oldnames": [],
 "aliases": [
  "ffmpeg@9"
 ],
 "versioned_formulae": [
  "ffmpeg@8"
 ],
 "desc": "Play, record, convert, and stream select audio and video …",
 "license": "GPL-3.0-or-later",
 "homepage": "https://ffmpeg.org/",
 "versions": {
  "stable": "9.1",
  "head": "HEAD",
  "bottle": true
 },
 "urls": {
  "stable": {
   "url": "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz",
   "tag": null,
   "revision": null,
   "using": null,
   "checksum": "1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8…"
  },
  "head": {
   "url": "https://github.com/FFmpeg/FFmpeg.git",
   "branch": "master",
   "using": null
  }
 },
 "patches": [],
 "local_patch_checksums": {},
 "revision": 0
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
