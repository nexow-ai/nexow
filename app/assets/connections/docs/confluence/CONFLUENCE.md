# Confluence

Search pages in your Confluence wiki. Official API of atlassian.com.

**Keyed, read-only.** The user connects their own Confluence credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'confluence', path, params })` — `path` is the REST path on `https://<account>.atlassian.net`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/wiki/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.atlassian.net) by the server — keep it literal.

## Endpoints

### `search` — Full-text search of pages.

```
GET /wiki/rest/api/search?cql=text~"{query}"&limit=15
```

- `query` (required) — Search text. e.g. `vacaciones`

```js
const data = await ctx.data.venueGet({ provider: 'confluence', path: '/wiki/rest/api/search', params: { cql: 'text~"vacaciones"', limit: '15' } })
```

## Notes

- Credentials: Site (xxx.atlassian.net) + Email + API token. Get them at https://id.atlassian.com/manage-profile/security/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
