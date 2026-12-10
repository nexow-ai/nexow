# Mistral AI

Ask Mistral models with your own key. Official API of mistral.ai.

**Keyed, read-only.** The user connects their own Mistral AI credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mistral', path, params })` — `path` is the REST path on `https://api.mistral.ai`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…, POST `/v1/chat/completions` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `models` — Models.

```
GET /v1/models
```

```js
const data = await ctx.data.venueGet({ provider: 'mistral', path: '/v1/models' })
```

### `ask` — Ask a model.

```
POST /v1/chat/completions
```

- `prompt` (required) — Prompt. e.g. `Hola`
- `model` (default `mistral-small-latest`) — Model. e.g. `mistral-small-latest`

```js
const data = await ctx.data.venueGet({ provider: 'mistral', path: '/v1/chat/completions', params: { body: JSON.stringify({"model":"mistral-small-latest","messages":[{"role":"user","content":"Hola"}]}) } })
```

## Notes

- Credentials: API key. Get them at https://console.mistral.ai/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
