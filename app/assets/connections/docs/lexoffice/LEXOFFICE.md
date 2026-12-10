# Lexware Office

Lexware Office (lexoffice) invoices, quotes and contacts. Official API of lexoffice.de.

**Keyed, read-only.** The user connects their own Lexware Office credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'lexoffice', path, params })` — `path` is the REST path on `https://api.lexoffice.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `vouchers` — Latest invoices.

```
GET /v1/voucherlist?voucherType=invoice&voucherStatus=any&size=25&sort=voucherDate,DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'lexoffice', path: '/v1/voucherlist', params: { voucherType: 'invoice', voucherStatus: 'any', size: '25', sort: 'voucherDate,DESC' } })
```

### `contacts` — Search contacts.

```
GET /v1/contacts?name={query}&size=25
```

- `query` (default `''`) — Name. e.g. `Muster`

```js
const data = await ctx.data.venueGet({ provider: 'lexoffice', path: '/v1/contacts', params: { name: 'Muster', size: '25' } })
```

## Notes

- Credentials: API key. Get them at https://app.lexoffice.de/addons/public-api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
