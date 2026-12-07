# Google Analytics

The user's **Google Analytics 4** properties, read-only, via
`ctx.data.venueGet({ provider: 'google_analytics', path, params })`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Find the property

```js
const { accountSummaries = [] } = await ctx.data.venueGet({
  provider: 'google_analytics',
  path: '/v1beta/accountSummaries'
})
// accountSummaries[].propertySummaries[] = { property: 'properties/123456789', displayName }
```

Also `/v1beta/properties/<id>`, `/v1beta/properties/<id>/dataStreams` and
`/v1beta/properties/<id>/metadata` (every dimension/metric name).

## Run a report

Reports are POSTs in Google's API: pass the request as a **JSON string** in `params.body`.

```js
const res = await ctx.data.venueGet({
  provider: 'google_analytics',
  path: '/v1beta/properties/123456789:runReport',
  params: {
    body: JSON.stringify({
      dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }],
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'activeUsers' }, { name: 'sessions' }],
      orderBys: [{ dimension: { dimensionName: 'date' } }]
    })
  }
})
// res.dimensionHeaders / res.metricHeaders + res.rows[].dimensionValues[].value / metricValues[].value (strings)
```

Same shape for `:runRealtimeReport` (last 30 minutes), `:runPivotReport`,
`:batchRunReports` and `:checkCompatibility`. Universal Analytics is gone: GA4 only.

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
