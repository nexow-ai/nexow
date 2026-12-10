# DuckDuckGo

Instant answers and related topics, without tracking. Official API of duckduckgo.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `instant` — DuckDuckGo instant answer (abstract, source, related topics).

```
GET https://api.duckduckgo.com/?q={query}&format=json&no_html=1&skip_disambig=1
```

- `query` (required) — Search text. e.g. `Ada Lovelace`

```js
const res = await ctx.data.http({ url: `https://api.duckduckgo.com/?q=${encodeURIComponent('Ada Lovelace')}&format=json&no_html=1&skip_disambig=1`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "Abstract": "Augusta Ada King, Countess of Lovelace, also known as Ada…",
 "AbstractSource": "Wikipedia",
 "AbstractText": "Augusta Ada King, Countess of Lovelace, also known as Ada…",
 "AbstractURL": "https://en.wikipedia.org/wiki/Ada_Lovelace",
 "Answer": "",
 "AnswerType": "",
 "Definition": "",
 "DefinitionSource": "",
 "DefinitionURL": "",
 "Entity": "scientist",
 "Heading": "Ada Lovelace",
 "Image": "/i/0b58063a76e3f831.png",
 "ImageHeight": 270,
 "ImageIsLogo": 0
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
