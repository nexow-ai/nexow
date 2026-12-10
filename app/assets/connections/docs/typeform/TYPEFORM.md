# Typeform

Your Typeform forms and their responses. Official API of typeform.com.

**Keyed, read-only.** The user connects their own Typeform credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'typeform', path, params })` — `path` is the REST path on `https://api.typeform.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/forms`…, GET `/forms/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `forms` — Forms.

```
GET /forms?page_size=20
```

```js
const data = await ctx.data.venueGet({ provider: 'typeform', path: '/forms', params: { page_size: '20' } })
```

### `responses` — Latest responses of a form.

```
GET /forms/{form_id}/responses?page_size=25
```

- `form_id` (required) — Form id. e.g. `u6nXL7`

```js
const data = await ctx.data.venueGet({ provider: 'typeform', path: '/forms/u6nXL7/responses', params: { page_size: '25' } })
```

## Notes

- Credentials: API key. Get them at https://admin.typeform.com/user/tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
