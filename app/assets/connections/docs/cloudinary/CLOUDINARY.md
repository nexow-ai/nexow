# Cloudinary

Images and videos in your Cloudinary account, and usage. Official API of cloudinary.com.

**Keyed, read-only.** The user connects their own Cloudinary credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'cloudinary', path, params })` — `path` is the REST path on `https://api.cloudinary.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1_1/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's cloud name by the server — keep it literal.

## Endpoints

### `images` — Latest images.

```
GET /v1_1/{account}/resources/image?max_results=30
```

```js
const data = await ctx.data.venueGet({ provider: 'cloudinary', path: '/v1_1/{account}/resources/image', params: { max_results: '30' } })
```

### `usage` — Plan usage.

```
GET /v1_1/{account}/usage
```

```js
const data = await ctx.data.venueGet({ provider: 'cloudinary', path: '/v1_1/{account}/usage' })
```

## Notes

- Credentials: Cloud name + API key + API secret. Get them at https://console.cloudinary.com/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
