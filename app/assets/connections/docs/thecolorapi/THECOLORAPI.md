# The Color API

Name, conversions and palettes of a color. Official API of thecolorapi.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `color` — Details of a color.

```
GET https://www.thecolorapi.com/id?hex={hex}
```

- `hex` (required) — Hex without #. e.g. `0047AB`

```js
const res = await ctx.data.http({ url: `https://www.thecolorapi.com/id?hex=${encodeURIComponent('0047AB')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "hex": {
  "value": "#0047AB",
  "clean": "0047AB"
 },
 "rgb": {
  "fraction": {
   "r": 0,
   "g": 0.2784313725490196,
   "b": 0.6705882352941176
  },
  "r": 0,
  "g": 71,
  "b": 171,
  "value": "rgb(0, 71, 171)"
 },
 "hsl": {
  "fraction": {
   "h": 0.5974658869395711,
   "s": 1,
   "l": 0.3352941176470588
  },
  "h": 215,
  "s": 100,
  "l": 34,
  "value": "hsl(215, 100%, 34%)"
 },
 "hsv": {
  "fraction": {
   "h": 0.5974658869395711,
   "s": 1,
   "v": 0.6705882352941176
  },
  "value": "hsv(215, 100%, 67%)",
  "h": 215,
  "s": 100,
  "v": 67
 },
 "name": {
  "value": "Cobalt",
  "closest_named_hex": "#0047AB",
  "exact_match_name": true,
  "distance": 0
 },
 "cmyk": {
  "fraction": {
   "c": 1,
   "m": 0.5847953216374269,
   "y": 0,
   "k": 0.3294117647058824
  },
  "value": "cmyk(100, 58, 0, 33)",
  "c": 100,
  "m": 58,
  "y": 0,
  "k": 33
 },
 "XYZ": {
  "fraction": {
   "X": 0.
…
```

### `scheme` — A palette from a color.

```
GET https://www.thecolorapi.com/scheme?hex={hex}&mode={mode}&count=5
```

- `hex` (required) — Hex without #. e.g. `0047AB`
- `mode` (default `analogic`) — monochrome, analogic, complement, triad…. e.g. `analogic`

```js
const res = await ctx.data.http({ url: `https://www.thecolorapi.com/scheme?hex=${encodeURIComponent('0047AB')}&mode=${encodeURIComponent('analogic')}&count=5`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "mode": "analogic",
 "count": "5",
 "colors": [
  {
   "hex": {
    "value": "…",
    "clean": "…"
   },
   "rgb": {
    "fraction": "…",
    "r": "…",
    "g": "…",
    "b": "…",
    "value": "…"
   },
   "hsl": {
    "fraction": "…",
    "h": "…",
    "s": "…",
    "l": "…",
    "value": "…"
   },
   "hsv": {
    "fraction": "…",
    "value": "…",
    "h": "…",
    "s": "…",
    "v": "…"
   },
   "name": {
    "value": "…",
    "closest_named_hex": "…",
    "exact_match_name": "…",
    "distance": "…"
   },
   "cmyk": {
    "fraction": "…",
    "value": "…",
    "c": "…",
    "m": "…",
    "y": "…",
    "k": "…"
   },
   "XYZ": {
    "fraction": "…",
    "value": "…",
    "X": "…",
    "Y": "…",
    "Z": "…"
   },
   "image": {
    "bare": "…",
    "named": "…"
   },
   "contrast": {
    "value": "…"
   },
   "_links": {
    "self": "…"
   },
   "_embedded": {}
  }
 ],
 "seed": {
  
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
