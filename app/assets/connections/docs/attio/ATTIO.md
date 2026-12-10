# Attio

People and companies in your Attio CRM. Official API of attio.com.

**Keyed, read-only.** The user connects their own Attio credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'attio', path, params })` — `path` is the REST path on `https://api.attio.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/v2/objects/companies/records/query` (a read query; JSON body as `params.body = JSON.stringify({...})`), POST `/v2/objects/people/records/query` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `people` — People records.

```
POST /v2/objects/people/records/query
```

```js
const data = await ctx.data.venueGet({ provider: 'attio', path: '/v2/objects/people/records/query', params: { body: JSON.stringify({"limit":25}) } })
```

### `companies` — Company records.

```
POST /v2/objects/companies/records/query
```

```js
const data = await ctx.data.venueGet({ provider: 'attio', path: '/v2/objects/companies/records/query', params: { body: JSON.stringify({"limit":25}) } })
```

## Notes

- Credentials: API key. Get them at https://attio.com/help/apps/other-apps/generating-an-api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
