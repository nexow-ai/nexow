# Together AI

Open models on Together AI. Official API of together.ai.

**Keyed, read-only.** The user connects their own Together AI credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'together', path, params })` — `path` is the REST path on `https://api.together.xyz`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `models` — Models.

```
GET /v1/models
```

```js
const data = await ctx.data.venueGet({ provider: 'together', path: '/v1/models' })
```

## Notes

- Credentials: API key. Get them at https://api.together.ai/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
