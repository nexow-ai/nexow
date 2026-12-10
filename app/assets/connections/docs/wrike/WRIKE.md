# Wrike

Search your active Wrike tasks by title. Official API of wrike.com.

**Keyed, read-only.** The user connects their own Wrike credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'wrike', path, params })` — `path` is the REST path on `https://www.wrike.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `tasks` — Search active tasks by title.

```
GET /api/v4/tasks?title={query}&status=Active
```

- `query` (default `''`) — Title text. e.g. `web`

```js
const data = await ctx.data.venueGet({ provider: 'wrike', path: '/api/v4/tasks', params: { title: 'web', status: 'Active' } })
```

## Notes

- Credentials: API key. Get them at https://help.wrike.com/hc/en-us/articles/210409445
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
