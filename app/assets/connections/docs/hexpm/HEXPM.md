# Hex

Elixir and Erlang packages. Official API of hex.pm.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search packages.

```
GET https://hex.pm/api/packages?search={query}&sort=downloads
```

- `query` (required) — Search text. e.g. `phoenix`

```js
const res = await ctx.data.http({ url: `https://hex.pm/api/packages?search=${encodeURIComponent('phoenix')}&sort=downloads`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "meta": {
   "links": {
    "github": "…"
   },
   "description": "Productive. Reliable. Fast. A productive web framework th…",
   "licenses": [
    "…"
   ],
   "maintainers": []
  },
  "name": "phoenix",
  "url": "https://hex.pm/api/packages/phoenix",
  "inserted_at": "2014-04-21T22:38:32.000000Z",
  "updated_at": "2026-12-10T10:22:18.456273Z",
  "repository": "hexpm",
  "releases": [
   {
    "version": "…",
    "url": "…",
    "has_docs": "…",
    "inserted_at": "…"
   }
  ],
  "html_url": "https://hex.pm/packages/phoenix",
  "latest_version": "1.8.18",
  "downloads": {
   "all": 162660128,
   "day": 114322,
   "recent": 7525605,
   "week": 634207
  },
  "docs_html_url": "https://phoenix.hexdocs.pm/",
  "retirements": {},
  "configs": {
   "erlang.mk": "dep_phoenix = hex 1.8.18",
   "mix.exs": "{:phoenix, \"~> 1.8\"}",
   "rebar.config": "{phoenix, \"1.8.18\"}"
  },
  "latest_
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
