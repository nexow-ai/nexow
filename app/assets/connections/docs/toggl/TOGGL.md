# Toggl Track

Your Toggl Track time entries. Official API of toggl.com.

**Keyed, read-only.** The user connects their own Toggl Track credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'toggl', path, params })` — `path` is the REST path on `https://api.track.toggl.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `entries` — Latest time entries.

```
GET /api/v9/me/time_entries
```

```js
const data = await ctx.data.venueGet({ provider: 'toggl', path: '/api/v9/me/time_entries' })
```

### `current` — Timer running now.

```
GET /api/v9/me/time_entries/current
```

```js
const data = await ctx.data.venueGet({ provider: 'toggl', path: '/api/v9/me/time_entries/current' })
```

## Notes

- Credentials: API key. Get them at https://track.toggl.com/profile
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
