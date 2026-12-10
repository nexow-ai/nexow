# Perplexity

Answers with cited sources from across the web. Official API of perplexity.ai.

**Keyed, read-only.** The user connects their own Perplexity credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'perplexity', path, params })` — `path` is the REST path on `https://api.perplexity.ai`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/chat/completions` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `ask` — Researched answer with citations.

```
POST /chat/completions
```

- `query` (required) — Question. e.g. `¿Qué ERP usan más las pymes en España?`

```js
const data = await ctx.data.venueGet({ provider: 'perplexity', path: '/chat/completions', params: { body: JSON.stringify({"model":"sonar","messages":[{"role":"user","content":"¿Qué ERP usan más las pymes en España?"}]}) } })
```

## Notes

- Credentials: API key. Get them at https://www.perplexity.ai/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
