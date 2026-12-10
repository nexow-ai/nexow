# Asana

Your Asana tasks and projects. Official API of asana.com.

**Keyed, read-only.** The user connects their own Asana credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'asana', path, params })` — `path` is the REST path on `https://app.asana.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `workspaces` — Workspaces and their ids.

```
GET /api/1.0/workspaces
```

```js
const data = await ctx.data.venueGet({ provider: 'asana', path: '/api/1.0/workspaces' })
```

### `my_tasks` — Your open tasks in a workspace.

```
GET /api/1.0/tasks?assignee=me&workspace={workspace}&completed_since=now&opt_fields=name,due_on,permalink_url&limit=50
```

- `workspace` (required) — Workspace id. e.g. `1201234567890`

```js
const data = await ctx.data.venueGet({ provider: 'asana', path: '/api/1.0/tasks', params: { assignee: 'me', workspace: '1201234567890', completed_since: 'now', opt_fields: 'name,due_on,permalink_url', limit: '50' } })
```

## Notes

- Credentials: API key. Get them at https://app.asana.com/0/my-apps
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
