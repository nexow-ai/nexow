# Klaviyo

Klaviyo lists, campaigns and profiles. Official API of klaviyo.com.

**Keyed, read-only.** The user connects their own Klaviyo credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'klaviyo', path, params })` — `path` is the REST path on `https://a.klaviyo.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `lists` — Lists.

```
GET /api/lists
```

```js
const data = await ctx.data.venueGet({ provider: 'klaviyo', path: '/api/lists' })
```

### `campaigns` — Email campaigns.

```
GET /api/campaigns?filter=equals(messages.channel,'email')
```

```js
const data = await ctx.data.venueGet({ provider: 'klaviyo', path: '/api/campaigns', params: { filter: 'equals(messages.channel,\'email\')' } })
```

### `profile` — Find a profile by email.

```
GET /api/profiles?filter=equals(email,"{email}")
```

- `email` (required) — Email. e.g. `ana@example.com`

```js
const data = await ctx.data.venueGet({ provider: 'klaviyo', path: '/api/profiles', params: { filter: 'equals(email,"ana@example.com")' } })
```

## Notes

- Credentials: API key. Get them at https://www.klaviyo.com/settings/account/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
