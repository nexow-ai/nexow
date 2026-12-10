# GitLab

GitLab.com projects, issues and merge requests. Official API of gitlab.com.

**Keyed, read-only.** The user connects their own GitLab credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'gitlab', path, params })` — `path` is the REST path on `https://gitlab.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `projects` — Your projects.

```
GET /api/v4/projects?membership=true&order_by=last_activity_at&per_page=25&simple=true
```

```js
const data = await ctx.data.venueGet({ provider: 'gitlab', path: '/api/v4/projects', params: { membership: 'true', order_by: 'last_activity_at', per_page: '25', simple: 'true' } })
```

### `issues` — Open issues assigned to you.

```
GET /api/v4/issues?scope=assigned_to_me&state=opened&per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'gitlab', path: '/api/v4/issues', params: { scope: 'assigned_to_me', state: 'opened', per_page: '25' } })
```

### `merge_requests` — Open merge requests assigned to you.

```
GET /api/v4/merge_requests?scope=assigned_to_me&state=opened&per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'gitlab', path: '/api/v4/merge_requests', params: { scope: 'assigned_to_me', state: 'opened', per_page: '25' } })
```

## Notes

- Credentials: API key. Get them at https://gitlab.com/-/user_settings/personal_access_tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
