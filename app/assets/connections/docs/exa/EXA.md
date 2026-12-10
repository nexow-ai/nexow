# Exa

Neural search: finds pages by meaning. Official API of exa.ai.

**Keyed, read-only.** The user connects their own Exa credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'exa', path, params })` — `path` is the REST path on `https://api.exa.ai`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/search` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Neural web search with page text.

```
POST /search
```

- `query` (required) — Search text. e.g. `startups de energía solar en España`

```js
const data = await ctx.data.venueGet({ provider: 'exa', path: '/search', params: { body: JSON.stringify({"query":"startups de energía solar en España","numResults":8,"contents":{"text":{"maxCharacters":1500}}}) } })
```

## Notes

- Credentials: API key. Get them at https://dashboard.exa.ai/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
