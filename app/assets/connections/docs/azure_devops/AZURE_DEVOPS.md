# Azure DevOps

Azure DevOps projects and builds. Official API of dev.azure.com.

**Keyed, read-only.** The user connects their own Azure DevOps credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'azure_devops', path, params })` — `path` is the REST path on `https://dev.azure.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/{account}/`…, GET `/{account}/_apis/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's organization by the server — keep it literal.

## Endpoints

### `projects` — Projects.

```
GET /{account}/_apis/projects?api-version=7.1
```

```js
const data = await ctx.data.venueGet({ provider: 'azure_devops', path: '/{account}/_apis/projects', params: { 'api-version': '7.1' } })
```

### `builds` — Latest builds of a project.

```
GET /{account}/{project}/_apis/build/builds?$top=15&api-version=7.1
```

- `project` (required) — Project. e.g. `Web`

```js
const data = await ctx.data.venueGet({ provider: 'azure_devops', path: '/{account}/Web/_apis/build/builds', params: { $top: '15', 'api-version': '7.1' } })
```

## Notes

- Credentials: Organization + API key. Get them at https://learn.microsoft.com/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
