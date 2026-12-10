# Shortcut

Search the stories in your Shortcut workspace. Official API of shortcut.com.

**Keyed, read-only.** The user connects their own Shortcut credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'shortcut', path, params })` — `path` is the REST path on `https://api.app.shortcut.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search stories.

```
GET /api/v3/search/stories?query={query}&page_size=20
```

- `query` (required) — Search text. e.g. `owner:me !is:done`

```js
const data = await ctx.data.venueGet({ provider: 'shortcut', path: '/api/v3/search/stories', params: { query: 'owner:me !is:done', page_size: '20' } })
```

## Notes

- Credentials: API key. Get them at https://app.shortcut.com/settings/account/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
