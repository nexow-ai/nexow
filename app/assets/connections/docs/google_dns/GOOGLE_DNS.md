# Google Public DNS

Look up DNS records of any domain. Official API of dns.google.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `resolve` — DNS records of a domain.

```
GET https://dns.google/resolve?name={domain}&type={type}
```

- `domain` (required) — Domain. e.g. `example.com`
- `type` (default `A`) — A, AAAA, MX, TXT, NS, CNAME…. e.g. `A`

```js
const res = await ctx.data.http({ url: `https://dns.google/resolve?name=${encodeURIComponent('example.com')}&type=${encodeURIComponent('A')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "Status": 0,
 "TC": false,
 "RD": true,
 "RA": true,
 "AD": true,
 "CD": false,
 "Question": [
  {
   "name": "example.com.",
   "type": 1
  }
 ],
 "Answer": [
  {
   "name": "example.com.",
   "type": 1,
   "TTL": 300,
   "data": "104.20.23.154"
  }
 ],
 "Comment": "Response from 173.245.58.162."
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
