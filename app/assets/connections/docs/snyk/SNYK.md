# Snyk

Snyk organizations and your projects’ vulnerabilities. Official API of snyk.io.

**Keyed, read-only.** The user connects their own Snyk credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'snyk', path, params })` — `path` is the REST path on `https://api.snyk.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/rest/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `orgs` — Organizations and their ids.

```
GET /rest/orgs?version=2024-10-15
```

```js
const data = await ctx.data.venueGet({ provider: 'snyk', path: '/rest/orgs', params: { version: '2024-10-15' } })
```

### `issues` — Open issues of an organization.

```
GET /rest/orgs/{org_id}/issues?version=2024-10-15&limit=25
```

- `org_id` (required) — Organization id. e.g. `00000000-0000-0000-0000-000000000000`

```js
const data = await ctx.data.venueGet({ provider: 'snyk', path: '/rest/orgs/00000000-0000-0000-0000-000000000000/issues', params: { version: '2024-10-15', limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://app.snyk.io/account
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
