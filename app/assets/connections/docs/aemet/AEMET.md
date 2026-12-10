# AEMET

Spain's official weather agency forecast by municipality. Official API of aemet.es.

**Keyed, read-only.** The user connects their own AEMET credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'aemet', path, params })` — `path` is the REST path on `https://opendata.aemet.es`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/opendata/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `forecast` — Daily forecast of a municipality (INE code); answers with a link to the data.

```
GET /opendata/api/prediccion/especifica/municipio/diaria/{municipality}
```

- `municipality` (required) — INE municipality code (28079 Madrid). e.g. `28079`

```js
const data = await ctx.data.venueGet({ provider: 'aemet', path: '/opendata/api/prediccion/especifica/municipio/diaria/28079' })
```

## Notes

- Credentials: API key. Get them at https://opendata.aemet.es/centrodedescargas/altaUsuario
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
