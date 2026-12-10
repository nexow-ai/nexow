# Intercom

Intercom conversations and contacts. Official API of intercom.com.

**Keyed, read-only.** The user connects their own Intercom credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'intercom', path, params })` — `path` is the REST path on `https://api.intercom.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/conversations`…, POST `/contacts/search` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `conversations` — Latest conversations.

```
GET /conversations?per_page=20
```

```js
const data = await ctx.data.venueGet({ provider: 'intercom', path: '/conversations', params: { per_page: '20' } })
```

### `contacts` — Search contacts by email.

```
POST /contacts/search
```

- `query` (required) — Part of the email. e.g. `example.com`

```js
const data = await ctx.data.venueGet({ provider: 'intercom', path: '/contacts/search', params: { body: JSON.stringify({"query":{"field":"email","operator":"~","value":"example.com"}}) } })
```

## Notes

- Credentials: API key. Get them at https://developers.intercom.com/docs/build-an-integration/learn-more/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
