# Cloudflare

Cloudflare domains (zones) and DNS records. Official API of cloudflare.com.

**Keyed, read-only.** The user connects their own Cloudflare credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'cloudflare', path, params })` — `path` is the REST path on `https://api.cloudflare.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/client/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `zones` — Domains and their ids.

```
GET /client/v4/zones?per_page=50
```

```js
const data = await ctx.data.venueGet({ provider: 'cloudflare', path: '/client/v4/zones', params: { per_page: '50' } })
```

### `dns` — DNS records of a zone.

```
GET /client/v4/zones/{zone_id}/dns_records?per_page=100
```

- `zone_id` (required) — Zone id. e.g. `023e105f4ecef8ad9ca31a8372d0c353`

```js
const data = await ctx.data.venueGet({ provider: 'cloudflare', path: '/client/v4/zones/023e105f4ecef8ad9ca31a8372d0c353/dns_records', params: { per_page: '100' } })
```

## Notes

- Credentials: API key. Get them at https://dash.cloudflare.com/profile/api-tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
