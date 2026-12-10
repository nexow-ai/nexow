# Jira

Jira issues and projects (JQL). Official API of atlassian.com.

**Keyed, read-only.** The user connects their own Jira credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'jira', path, params })` — `path` is the REST path on `https://<account>.atlassian.net`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/rest/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.atlassian.net) by the server — keep it literal.

## Endpoints

### `search` — Search issues with JQL (default: your open issues).

```
GET /rest/api/3/search/jql?jql={jql}&maxResults=25&fields=summary,status,assignee,priority,updated,duedate
```

- `jql` (default `assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC`) — JQL query. e.g. `project = WEB AND status != Done`

```js
const data = await ctx.data.venueGet({ provider: 'jira', path: '/rest/api/3/search/jql', params: { jql: 'assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC', maxResults: '25', fields: 'summary,status,assignee,priority,updated,duedate' } })
```

### `projects` — Projects.

```
GET /rest/api/3/project/search?maxResults=50
```

```js
const data = await ctx.data.venueGet({ provider: 'jira', path: '/rest/api/3/project/search', params: { maxResults: '50' } })
```

## Notes

- Credentials: Site (xxx.atlassian.net) + Email + API token. Get them at https://id.atlassian.com/manage-profile/security/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
