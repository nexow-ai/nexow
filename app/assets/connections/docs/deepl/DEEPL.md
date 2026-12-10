# DeepL

Professional translation with DeepL (free key). Official API of deepl.com.

**Keyed, read-only.** The user connects their own DeepL credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'deepl', path, params })` — `path` is the REST path on `https://api-free.deepl.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…, POST `/v2/translate` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `translate` — Translate text.

```
POST /v2/translate
```

- `text` (required) — Text. e.g. `Hello, how are you?`
- `to` (default `ES`) — Target language (ES, EN-GB, FR, DE…). e.g. `ES`

```js
const data = await ctx.data.venueGet({ provider: 'deepl', path: '/v2/translate', params: { body: JSON.stringify({"text":["Hello, how are you?"],"target_lang":"ES"}) } })
```

### `usage` — Characters used this month.

```
GET /v2/usage
```

```js
const data = await ctx.data.venueGet({ provider: 'deepl', path: '/v2/usage' })
```

## Notes

- Credentials: API key. Get them at https://www.deepl.com/your-account/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
