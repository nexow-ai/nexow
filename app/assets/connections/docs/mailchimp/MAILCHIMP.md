# Mailchimp

Mailchimp audiences, campaigns and subscribers. Official API of mailchimp.com.

**Keyed, read-only.** The user connects their own Mailchimp credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mailchimp', path, params })` — `path` is the REST path on `https://<account>.api.mailchimp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/3.0/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's data center (end of the key, e.g. us21) by the server — keep it literal.

## Endpoints

### `lists` — Audiences with member counts.

```
GET /3.0/lists?count=20
```

```js
const data = await ctx.data.venueGet({ provider: 'mailchimp', path: '/3.0/lists', params: { count: '20' } })
```

### `campaigns` — Latest campaigns with opens and clicks.

```
GET /3.0/campaigns?count=20&sort_field=create_time&sort_dir=DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'mailchimp', path: '/3.0/campaigns', params: { count: '20', sort_field: 'create_time', sort_dir: 'DESC' } })
```

### `members` — Search subscribers.

```
GET /3.0/search-members?query={query}
```

- `query` (required) — Search text. e.g. `ana@example.com`

```js
const data = await ctx.data.venueGet({ provider: 'mailchimp', path: '/3.0/search-members', params: { query: 'ana@example.com' } })
```

## Notes

- Credentials: Data center (end of the key, e.g. us21) + API key. Get them at https://mailchimp.com/help/about-api-keys/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
