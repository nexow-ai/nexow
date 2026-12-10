# WhatsApp Business

Your WhatsApp Business number and its quality rating (Meta official API). Official API of whatsapp.com.

**Keyed, read-only.** The user connects their own WhatsApp Business credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'whatsapp_business', path, params })` — `path` is the REST path on `https://graph.facebook.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v21.0/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's phone number id by the server — keep it literal.

## Endpoints

### `number` — Your business number and its quality.

```
GET /v21.0/{account}
```

```js
const data = await ctx.data.venueGet({ provider: 'whatsapp_business', path: '/v21.0/{account}' })
```

## Notes

- Credentials: Phone number ID + API key. Get them at https://developers.facebook.com/docs/whatsapp/cloud-api/get-started
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
