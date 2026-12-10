# Freshsales

Search contacts, accounts and deals in Freshsales. Official API of freshworks.com.

**Keyed, read-only.** The user connects their own Freshsales credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'freshsales', path, params })` — `path` is the REST path on `https://<account>.myfreshworks.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/crm/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's domain (xxx.myfreshworks.com) by the server — keep it literal.

## Endpoints

### `search` — Search contacts, accounts and deals.

```
GET /crm/sales/api/search?q={query}&include=contact,sales_account,deal
```

- `query` (required) — Search text. e.g. `acme`

```js
const data = await ctx.data.venueGet({ provider: 'freshsales', path: '/crm/sales/api/search', params: { q: 'acme', include: 'contact,sales_account,deal' } })
```

## Notes

- Credentials: Domain (xxx.myfreshworks.com) + API key. Get them at https://crmsupport.freshworks.com/support/solutions/articles/50000002503
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
