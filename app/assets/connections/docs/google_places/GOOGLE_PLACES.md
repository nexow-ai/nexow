# Google Places

Google Maps businesses and places with ratings and hours. Official API of maps.google.com.

**Keyed, read-only.** The user connects their own Google Places credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'google_places', path, params })` — `path` is the REST path on `https://places.googleapis.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/v1/places:searchText` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Find places by text (e.g. "ferretería en Valencia").

```
POST /v1/places:searchText
```

- `query` (required) — Search text. e.g. `ferretería en Valencia`

```js
const data = await ctx.data.venueGet({ provider: 'google_places', path: '/v1/places:searchText', params: { body: JSON.stringify({"textQuery":"ferretería en Valencia","languageCode":"es"}) } })
```

## Notes

- Credentials: API key. Get them at https://console.cloud.google.com/google/maps-apis/credentials
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
