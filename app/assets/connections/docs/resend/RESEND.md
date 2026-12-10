# Resend

Resend domains and sent emails. Official API of resend.com.

**Keyed, read-only.** The user connects their own Resend credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'resend', path, params })` — `path` is the REST path on `https://api.resend.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/domains`…, GET `/emails`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `domains` — Sending domains.

```
GET /domains
```

```js
const data = await ctx.data.venueGet({ provider: 'resend', path: '/domains' })
```

### `emails` — Latest sent emails.

```
GET /emails?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'resend', path: '/emails', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://resend.com/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
