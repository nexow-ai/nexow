# Bitbucket

Your Bitbucket repositories and pull requests. Official API of bitbucket.org.

**Keyed, read-only.** The user connects their own Bitbucket credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'bitbucket', path, params })` — `path` is the REST path on `https://api.bitbucket.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/2.0/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `repos` — Repositories of a workspace, latest updated first.

```
GET /2.0/repositories/{workspace}?pagelen=25&sort=-updated_on
```

- `workspace` (required) — Workspace. e.g. `atlassian`

```js
const data = await ctx.data.venueGet({ provider: 'bitbucket', path: '/2.0/repositories/atlassian', params: { pagelen: '25', sort: '-updated_on' } })
```

### `pulls` — Open pull requests of a repository.

```
GET /2.0/repositories/{workspace}/{repo}/pullrequests?state=OPEN
```

- `workspace` (required) — Workspace. e.g. `miempresa`
- `repo` (required) — Repository. e.g. `web`

```js
const data = await ctx.data.venueGet({ provider: 'bitbucket', path: '/2.0/repositories/miempresa/web/pullrequests', params: { state: 'OPEN' } })
```

## Notes

- Credentials: Email + API token. Get them at https://id.atlassian.com/manage-profile/security/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
