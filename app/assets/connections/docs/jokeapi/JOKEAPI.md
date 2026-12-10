# JokeAPI

Jokes in several languages. Official API of jokeapi.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `joke` — A safe random joke (lang: es, en, de, fr, pt, cs).

```
GET https://v2.jokeapi.dev/joke/Any?lang={lang}&safe-mode
```

- `lang` (default `es`) — Language. e.g. `es`

```js
const res = await ctx.data.http({ url: `https://v2.jokeapi.dev/joke/Any?lang=${encodeURIComponent('es')}&safe-mode`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "error": false,
 "category": "Programming",
 "type": "single",
 "joke": "No te despedirán del trabajo, si nunca comentas tu código…",
 "flags": {
  "nsfw": false,
  "religious": false,
  "political": false,
  "racist": false,
  "sexist": false,
  "explicit": false
 },
 "safe": true,
 "id": 3,
 "lang": "es"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
