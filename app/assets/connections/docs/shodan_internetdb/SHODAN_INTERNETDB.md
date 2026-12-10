# Shodan InternetDB

Open ports and known vulnerabilities of an IP. Official API of shodan.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `ip` — What Shodan knows about an IP.

```
GET https://internetdb.shodan.io/{ip}
```

- `ip` (required) — IP address. e.g. `8.8.8.8`

```js
const res = await ctx.data.http({ url: `https://internetdb.shodan.io/${encodeURIComponent('8.8.8.8')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "cpes": [],
 "hostnames": [
  "test1.dur.ac.uk"
 ],
 "ip": "8.8.8.8",
 "ports": [
  53
 ],
 "tags": [
  "pqc"
 ],
 "vulns": []
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
