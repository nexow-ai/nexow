# Storyblok

Search published Storyblok stories. Official API of storyblok.com.

**Keyed, read-only.** The user connects their own Storyblok credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'storyblok', path, params })` — `path` is the REST path on `https://api.storyblok.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `stories` — Search stories.

```
GET /v2/cdn/stories?search_term={query}&per_page=20
```

- `query` (default `''`) — Search text. e.g. `home`

```js
const data = await ctx.data.venueGet({ provider: 'storyblok', path: '/v2/cdn/stories', params: { search_term: 'home', per_page: '20' } })
```

## Notes

- Credentials: API key. Get them at https://www.storyblok.com/docs/api/content-delivery/v2/getting-started/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
