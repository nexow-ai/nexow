# Atlassian Statuspage

Your status pages, components and incidents. Official API of statuspage.io.

**Keyed, read-only.** The user connects their own Atlassian Statuspage credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'statuspage', path, params })` — `path` is the REST path on `https://api.statuspage.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `pages` — Status pages.

```
GET /v1/pages
```

```js
const data = await ctx.data.venueGet({ provider: 'statuspage', path: '/v1/pages' })
```

### `incidents` — Unresolved incidents of a page.

```
GET /v1/pages/{page_id}/incidents/unresolved
```

- `page_id` (required) — Page id. e.g. `kctbh9vrtdwd`

```js
const data = await ctx.data.venueGet({ provider: 'statuspage', path: '/v1/pages/kctbh9vrtdwd/incidents/unresolved' })
```

## Notes

- Credentials: API key. Get them at https://support.atlassian.com/statuspage/docs/create-and-manage-api-keys/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
