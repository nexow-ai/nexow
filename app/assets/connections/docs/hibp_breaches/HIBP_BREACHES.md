# Have I Been Pwned

Known data breaches of a website or service. Official API of haveibeenpwned.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `breaches` — Breaches of a domain.

```
GET https://haveibeenpwned.com/api/v3/breaches?domain={domain}
```

- `domain` (required) — Domain. e.g. `adobe.com`

```js
const res = await ctx.data.http({ url: `https://haveibeenpwned.com/api/v3/breaches?domain=${encodeURIComponent('adobe.com')}`, headers: {"User-Agent":"Jarvis/1.0 (desktop assistant)"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "Name": "Adobe",
  "Title": "Adobe",
  "Domain": "adobe.com",
  "BreachDate": "2013-10-04",
  "AddedDate": "2013-12-04T00:00:00Z",
  "ModifiedDate": "2022-05-15T23:52:49Z",
  "PwnCount": 152445165,
  "Description": "In October 2013, 153 million Adobe accounts were breached…",
  "LogoPath": "https://logos.haveibeenpwned.com/Adobe.png",
  "Attribution": null,
  "DisclosureUrl": null,
  "DataClasses": [
   "Email addresses"
  ],
  "IsVerified": true,
  "IsFabricated": false
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
