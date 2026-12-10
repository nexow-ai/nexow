# Todoist

Your Todoist tasks by filter, and your projects. Official API of todoist.com.

**Keyed, read-only.** The user connects their own Todoist credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'todoist', path, params })` — `path` is the REST path on `https://api.todoist.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `tasks` — Tasks matching a filter (default: today and overdue).

```
GET /api/v1/tasks/filter?query={filter}
```

- `filter` (default `today | overdue`) — Todoist filter. e.g. `today | overdue`

```js
const data = await ctx.data.venueGet({ provider: 'todoist', path: '/api/v1/tasks/filter', params: { query: 'today | overdue' } })
```

### `projects` — Projects.

```
GET /api/v1/projects
```

```js
const data = await ctx.data.venueGet({ provider: 'todoist', path: '/api/v1/projects' })
```

## Notes

- Credentials: API key. Get them at https://app.todoist.com/app/settings/integrations/developer
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
