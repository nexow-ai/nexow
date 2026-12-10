# Cohere

The list of Cohere models available with your key. Official API of cohere.com.

**Keyed, read-only.** The user connects their own Cohere credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'cohere', path, params })` — `path` is the REST path on `https://api.cohere.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `models` — Models.

```
GET /v1/models
```

```js
const data = await ctx.data.venueGet({ provider: 'cohere', path: '/v1/models' })
```

## Notes

- Credentials: API key. Get them at https://dashboard.cohere.com/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
