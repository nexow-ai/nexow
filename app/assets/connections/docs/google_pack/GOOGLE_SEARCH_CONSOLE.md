# Google Search Console

Search performance of the user's **verified sites**, read-only, via
`ctx.data.venueGet({ provider: 'google_search_console', path, params })`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Paths

| Path | Method in Google | Notes |
|---|---|---|
| `/webmasters/v3/sites` | GET | `siteEntry[]` = `{ siteUrl, permissionLevel }` |
| `/webmasters/v3/sites/<site>` | GET | |
| `/webmasters/v3/sites/<site>/sitemaps` | GET | |
| `/webmasters/v3/sites/<site>/searchAnalytics/query` | POST | request in `params.body` |
| `/v1/urlInspection/index:inspect` | POST | body `{ inspectionUrl, siteUrl }` |

`<site>` is `encodeURIComponent(siteUrl)`, with `siteUrl` either `https://example.com/`
or `sc-domain:example.com`, exactly as `/webmasters/v3/sites` lists it.

```js
const site = encodeURIComponent('sc-domain:example.com')
const { rows = [] } = await ctx.data.venueGet({
  provider: 'google_search_console',
  path: `/webmasters/v3/sites/${site}/searchAnalytics/query`,
  params: {
    body: JSON.stringify({ startDate: '2026-11-01', endDate: '2026-11-30', dimensions: ['query'], rowLimit: 100 })
  }
})
// rows[] = { keys: ['query text'], clicks, impressions, ctr, position }
```

Data lags 2–3 days; `rowLimit` max 25000.

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
