# Groq

Ultra-fast open models on Groq. Official API of groq.com.

**Keyed, read-only.** The user connects their own Groq credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'groq', path, params })` — `path` is the REST path on `https://api.groq.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/openai/`…, POST `/openai/v1/chat/completions` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `models` — Models.

```
GET /openai/v1/models
```

```js
const data = await ctx.data.venueGet({ provider: 'groq', path: '/openai/v1/models' })
```

### `ask` — Ask a model.

```
POST /openai/v1/chat/completions
```

- `prompt` (required) — Prompt. e.g. `Hola`
- `model` (default `llama-3.3-70b-versatile`) — Model. e.g. `llama-3.3-70b-versatile`

```js
const data = await ctx.data.venueGet({ provider: 'groq', path: '/openai/v1/chat/completions', params: { body: JSON.stringify({"model":"llama-3.3-70b-versatile","messages":[{"role":"user","content":"Hola"}]}) } })
```

## Notes

- Credentials: API key. Get them at https://console.groq.com/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
