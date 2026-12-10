# CircleCI

Your CircleCI user and the latest pipelines of a project. Official API of circleci.com.

**Keyed, read-only.** The user connects their own CircleCI credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'circleci', path, params })` — `path` is the REST path on `https://circleci.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `me` — Your user.

```
GET /api/v2/me
```

```js
const data = await ctx.data.venueGet({ provider: 'circleci', path: '/api/v2/me' })
```

### `pipelines` — Latest pipelines of a project.

```
GET /api/v2/project/{slug}/pipeline
```

- `slug` (required) — Project slug (vcs/org/repo). e.g. `gh/CircleCI-Public/circleci-cli`

```js
const data = await ctx.data.venueGet({ provider: 'circleci', path: '/api/v2/project/gh%2FCircleCI-Public%2Fcircleci-cli/pipeline' })
```

## Notes

- Credentials: API key. Get them at https://app.circleci.com/settings/user/tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
