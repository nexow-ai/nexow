# Europe PMC

Open life-science articles. Official API of europepmc.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Europe PMC articles.

```
GET https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={query}&format=json&pageSize=8
```

- `query` (required) — Search text. e.g. `microbiome`

```js
const res = await ctx.data.http({ url: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent('microbiome')}&format=json&pageSize=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
