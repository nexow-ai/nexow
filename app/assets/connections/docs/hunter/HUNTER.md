# Hunter

Find and verify a company's professional emails. Official API of hunter.io.

**Keyed, read-only.** The user connects their own Hunter credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'hunter', path, params })` — `path` is the REST path on `https://api.hunter.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `domain` — Emails found for a company domain.

```
GET /v2/domain-search?domain={domain}&limit=10
```

- `domain` (required) — Company domain. e.g. `stripe.com`

```js
const data = await ctx.data.venueGet({ provider: 'hunter', path: '/v2/domain-search', params: { domain: 'stripe.com', limit: '10' } })
```

### `verify` — Check whether an email exists.

```
GET /v2/email-verifier?email={email}
```

- `email` (required) — Email. e.g. `patrick@stripe.com`

```js
const data = await ctx.data.venueGet({ provider: 'hunter', path: '/v2/email-verifier', params: { email: 'patrick@stripe.com' } })
```

## Notes

- Credentials: API key. Get them at https://hunter.io/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
