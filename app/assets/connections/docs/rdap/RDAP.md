# RDAP (whois)

Who holds a domain and when it expires (official whois). Official API of rdap.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `domain` — Registration data of a domain.

```
GET https://rdap.org/domain/{domain}
```

- `domain` (required) — Domain. e.g. `google.com`

```js
const res = await ctx.data.http({ url: `https://rdap.org/domain/${encodeURIComponent('google.com')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "objectClassName": "domain",
 "handle": "2138514_DOMAIN_COM-VRSN",
 "ldhName": "GOOGLE.COM",
 "links": [
  {
   "value": "https://rdap.verisign.com/com/v1/domain/google.com",
   "rel": "self",
   "href": "https://rdap.verisign.com/com/v1/domain/google.com",
   "type": "application/rdap+json"
  }
 ],
 "status": [
  "client delete prohibited"
 ],
 "entities": [
  {
   "objectClassName": "entity",
   "handle": "292",
   "roles": [
    "…"
   ],
   "links": [
    "…"
   ],
   "publicIds": [
    "…"
   ],
   "vcardArray": [
    "…"
   ],
   "entities": [
    "…"
   ]
  }
 ],
 "events": [
  {
   "eventAction": "registration",
   "eventDate": "1997-09-15T04:00:00Z"
  }
 ],
 "secureDNS": {
  "delegationSigned": false
 },
 "nameservers": [
  {
   "objectClassName": "nameserver",
   "ldhName": "NS1.GOOGLE.COM"
  }
 ],
 "rdapConformance": [
  "rdap_level_0"
 ],
 "notices": [
  {
   "title": "Ter
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
