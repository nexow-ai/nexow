# Sanity

Query your Sanity content with GROQ. Official API of sanity.io.

**Keyed, read-only.** The user connects their own Sanity credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sanity', path, params })` — `path` is the REST path on `https://<account>.api.sanity.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2024-01-01/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's project id by the server — keep it literal.

## Endpoints

### `query` — Run a GROQ query.

```
GET /v2024-01-01/data/query/{dataset}?query={groq}
```

- `groq` (required) — GROQ query. e.g. `*[_type == "post"][0...20]{_id, title}`
- `dataset` (default `production`) — Dataset. e.g. `production`

```js
const data = await ctx.data.venueGet({ provider: 'sanity', path: '/v2024-01-01/data/query/production', params: { query: '*[_type == "post"][0...20]{_id, title}' } })
```

## Notes

- Credentials: Project ID + API key. Get them at https://www.sanity.io/docs/http-auth
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
