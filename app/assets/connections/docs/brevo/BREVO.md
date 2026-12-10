# Brevo

Brevo (formerly Sendinblue) contacts and campaigns. Official API of brevo.com.

**Keyed, read-only.** The user connects their own Brevo credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'brevo', path, params })` — `path` is the REST path on `https://api.brevo.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `contacts` — Latest contacts.

```
GET /v3/contacts?limit=25&sort=desc
```

```js
const data = await ctx.data.venueGet({ provider: 'brevo', path: '/v3/contacts', params: { limit: '25', sort: 'desc' } })
```

### `campaigns` — Email campaigns with stats.

```
GET /v3/emailCampaigns?limit=20&sort=desc
```

```js
const data = await ctx.data.venueGet({ provider: 'brevo', path: '/v3/emailCampaigns', params: { limit: '20', sort: 'desc' } })
```

### `account` — Plan and remaining credits.

```
GET /v3/account
```

```js
const data = await ctx.data.venueGet({ provider: 'brevo', path: '/v3/account' })
```

## Notes

- Credentials: API key. Get them at https://app.brevo.com/settings/keys/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
