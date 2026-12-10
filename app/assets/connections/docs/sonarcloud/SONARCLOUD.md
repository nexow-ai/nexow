# SonarQube Cloud

Code quality and alerts of your SonarQube Cloud projects. Official API of sonarcloud.io.

**Keyed, read-only.** The user connects their own SonarQube Cloud credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sonarcloud', path, params })` — `path` is the REST path on `https://sonarcloud.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `projects` — Projects of an organization.

```
GET /api/projects/search?organization={org}
```

- `org` (required) — Organization key. e.g. `miempresa`

```js
const data = await ctx.data.venueGet({ provider: 'sonarcloud', path: '/api/projects/search', params: { organization: 'miempresa' } })
```

### `quality` — Quality gate of a project.

```
GET /api/qualitygates/project_status?projectKey={project}
```

- `project` (required) — Project key. e.g. `SonarSource_sonar-scanner-npm`

```js
const data = await ctx.data.venueGet({ provider: 'sonarcloud', path: '/api/qualitygates/project_status', params: { projectKey: 'SonarSource_sonar-scanner-npm' } })
```

## Notes

- Credentials: API key. Get them at https://sonarcloud.io/account/security
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
