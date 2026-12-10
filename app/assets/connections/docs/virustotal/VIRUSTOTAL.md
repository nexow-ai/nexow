# VirusTotal

Reputation of a domain, IP or file from 70 antivirus engines. Official API of virustotal.com.

**Keyed, read-only.** The user connects their own VirusTotal credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'virustotal', path, params })` — `path` is the REST path on `https://www.virustotal.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `domain` — Report of a domain.

```
GET /api/v3/domains/{domain}
```

- `domain` (required) — Domain. e.g. `example.com`

```js
const data = await ctx.data.venueGet({ provider: 'virustotal', path: '/api/v3/domains/example.com' })
```

## Notes

- Credentials: API key. Get them at https://www.virustotal.com/gui/my-apikey
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
