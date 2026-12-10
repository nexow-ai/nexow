# ClickUp

ClickUp workspaces and tasks. Official API of clickup.com.

**Keyed, read-only.** The user connects their own ClickUp credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'clickup', path, params })` — `path` is the REST path on `https://api.clickup.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `teams` — Workspaces and their ids.

```
GET /api/v2/team
```

```js
const data = await ctx.data.venueGet({ provider: 'clickup', path: '/api/v2/team' })
```

### `tasks` — Open tasks of a workspace.

```
GET /api/v2/team/{team_id}/task?include_closed=false&subtasks=true
```

- `team_id` (required) — Workspace id. e.g. `9012345678`

```js
const data = await ctx.data.venueGet({ provider: 'clickup', path: '/api/v2/team/9012345678/task', params: { include_closed: 'false', subtasks: 'true' } })
```

## Notes

- Credentials: API key. Get them at https://app.clickup.com/settings/apps
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
