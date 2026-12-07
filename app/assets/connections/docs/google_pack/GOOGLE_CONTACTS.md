# Google Contacts

The user's own **Google Contacts** through the People API, read-only, via
`ctx.data.venueGet({ provider: 'google_contacts', path, params })`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Paths

| Path | Params |
|---|---|
| `/v1/people/me/connections` | `personFields` **required**, `pageSize` (≤1000), `pageToken`, `sortOrder` |
| `/v1/people:searchContacts` | `query`, `readMask` **required**, `pageSize` (≤30) |
| `/v1/people/<id>` | `personFields` **required** (`<id>` from `resourceName` `people/<id>`) |
| `/v1/people:batchGet` | `resourceNames`, `personFields` |
| `/v1/contactGroups`, `/v1/contactGroups/<id>` | |

```js
const { connections = [] } = await ctx.data.venueGet({
  provider: 'google_contacts',
  path: '/v1/people/me/connections',
  params: { personFields: 'names,emailAddresses,phoneNumbers', pageSize: 200 }
})
```

- Search needs a warm-up: Google recommends one `searchContacts` call with an empty
  `query` before the first real search.
- **Personal data**: keep it inside the user's own widget.

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
