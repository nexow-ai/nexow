# Vultr

The list of your Vultr cloud instances. Official API of vultr.com.

**Keyed, read-only.** The user connects their own Vultr credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'vultr', path, params })` — `path` is the REST path on `https://api.vultr.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `instances` — Instances.

```
GET /v2/instances
```

```js
const data = await ctx.data.venueGet({ provider: 'vultr', path: '/v2/instances' })
```

## Notes

- Credentials: API key. Get them at https://my.vultr.com/settings/#settingsapi
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
