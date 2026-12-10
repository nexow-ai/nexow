# Crisp

Your website chat conversations in Crisp. Official API of crisp.chat.

**Keyed, read-only.** The user connects their own Crisp credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'crisp', path, params })` — `path` is the REST path on `https://api.crisp.chat`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's website id by the server — keep it literal.

## Endpoints

### `conversations` — Latest conversations.

```
GET /v1/website/{account}/conversations/1
```

```js
const data = await ctx.data.venueGet({ provider: 'crisp', path: '/v1/website/{account}/conversations/1' })
```

## Notes

- Credentials: Website ID + Identifier + Key. Get them at https://docs.crisp.chat/guides/rest-api/authentication/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
