# YouTrack

Search YouTrack Cloud issues. Official API of jetbrains.com.

**Keyed, read-only.** The user connects their own YouTrack credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'youtrack', path, params })` — `path` is the REST path on `https://<account>.youtrack.cloud`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.youtrack.cloud) by the server — keep it literal.

## Endpoints

### `search` — Search issues (YouTrack query).

```
GET /api/issues?query={query}&fields=idReadable,summary,resolved&$top=25
```

- `query` (default `for: me #Unresolved`) — YouTrack query. e.g. `for: me #Unresolved`

```js
const data = await ctx.data.venueGet({ provider: 'youtrack', path: '/api/issues', params: { query: 'for: me #Unresolved', fields: 'idReadable,summary,resolved', $top: '25' } })
```

## Notes

- Credentials: Site (xxx.youtrack.cloud) + API key. Get them at https://www.jetbrains.com/help/youtrack/cloud/manage-permanent-token.html
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
