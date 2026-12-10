# 17TRACK

Status of parcels registered with 17TRACK, any carrier. Official API of 17track.net.

**Keyed, read-only.** The user connects their own 17TRACK credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'track17', path, params })` — `path` is the REST path on `https://api.17track.net`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/track/v2.2/gettrackinfo` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `status` — Tracking details of a registered number.

```
POST /track/v2.2/gettrackinfo
```

- `tracking` (required) — Tracking number. e.g. `RR123456789CN`

```js
const data = await ctx.data.venueGet({ provider: 'track17', path: '/track/v2.2/gettrackinfo', params: { body: JSON.stringify([{"number":"RR123456789CN"}]) } })
```

## Notes

- Credentials: API key. Get them at https://api.17track.net/en/admin/settings
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
