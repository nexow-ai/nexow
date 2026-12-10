# Twitch

Twitch live streams and channels. Official API of twitch.tv.

**Keyed, read-only.** The user connects their own Twitch credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'twitch', path, params })` — `path` is the REST path on `https://api.twitch.tv`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/helix/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `streams` — Top live streams (optionally in a language).

```
GET /helix/streams?first=20&language={lang}
```

- `lang` (default `es`) — Language. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'twitch', path: '/helix/streams', params: { first: '20', language: 'es' } })
```

### `channels` — Search channels.

```
GET /helix/search/channels?query={query}&first=10
```

- `query` (required) — Search text. e.g. `ibai`

```js
const data = await ctx.data.venueGet({ provider: 'twitch', path: '/helix/search/channels', params: { query: 'ibai', first: '10' } })
```

## Notes

- Credentials: Client ID + App access token. Get them at https://dev.twitch.tv/console/apps
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
