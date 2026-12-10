# Jotform

Jotform forms and submissions. Official API of jotform.com.

**Keyed, read-only.** The user connects their own Jotform credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'jotform', path, params })` — `path` is the REST path on `https://api.jotform.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/form/`…, GET `/user/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `forms` — Forms.

```
GET /user/forms?limit=20
```

```js
const data = await ctx.data.venueGet({ provider: 'jotform', path: '/user/forms', params: { limit: '20' } })
```

### `submissions` — Latest submissions of a form.

```
GET /form/{form_id}/submissions?limit=25
```

- `form_id` (required) — Form id. e.g. `241234567890`

```js
const data = await ctx.data.venueGet({ provider: 'jotform', path: '/form/241234567890/submissions', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://www.jotform.com/myaccount/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
