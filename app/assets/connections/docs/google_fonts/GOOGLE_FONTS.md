# Google Fonts

The full Google Fonts catalog. Official API of fonts.google.com.

**Keyed, read-only.** The user connects their own Google Fonts credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'google_fonts', path, params })` — `path` is the REST path on `https://www.googleapis.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/webfonts/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `fonts` — Fonts by popularity.

```
GET /webfonts/v1/webfonts?sort=popularity
```

```js
const data = await ctx.data.venueGet({ provider: 'google_fonts', path: '/webfonts/v1/webfonts', params: { sort: 'popularity' } })
```

## Notes

- Credentials: API key. Get them at https://console.cloud.google.com/apis/credentials
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
