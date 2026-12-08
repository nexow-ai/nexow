# Monitoring and analytics services (Grafana, Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude, Metabase)

Each connection holds the user's **own key**. Nexow's server attaches it, so it
never reaches widget code. These venues have **no candles**: read them with

```js
const data = await ctx.data.venueGet({ provider: 'sentry', path: '/api/0/organizations/', params: {} })
```

`history()` / `subscribe()` throw. Everything is **read-only**: paths are GET
under the service's API prefix, except for a few read QUERY endpoints. Those
are POST, and the JSON body is passed as a **string** in `params.body`.

| provider | Host | GET paths | POST (read queries, `params.body`) |
| --- | --- | --- | --- |
| `grafana` | the user's instance URL | `/api/…` | `/api/ds/query` |
| `prometheus` | the user's instance URL | `/api/v1/…` | — |
| `metabase` | the user's instance URL | `/api/…` | `/api/card/<id>/query` (body optional) |
| `datadog` | the account's site (US1/US3/US5/EU1/AP1/AP2/US1-FED) | `/api/v1/…`, `/api/v2/…` | `/api/v2/logs/events/search`, `/api/v2/query/timeseries`, `/api/v2/query/scalar` |
| `sentry` | sentry.io or de.sentry.io | `/api/0/…` | — |
| `pagerduty` | api.pagerduty.com or api.eu.pagerduty.com | any | — |
| `posthog` | us.posthog.com or eu.posthog.com | `/api/…` | `/api/projects/<id>/query/` (HogQL) |
| `amplitude` | amplitude.com or analytics.eu.amplitude.com | `/api/2/…`, `/api/3/…` | — |

Rules:
- A path that is not on the list is refused with a readable error, as is a
  `params.body` sent to a GET path. Paths must not contain `..`, `?` or `#`:
  put query values in `params`.
- At most 40 params, each up to 2,000 characters; a POST body up to 32,000.
- Self-hosted URLs must be public `https://` addresses. Redirects are
  refused, so the stored URL must be the final one.

## Recipes

- **Prometheus range**: `{ path: '/api/v1/query_range', params: { query: 'rate(http_requests_total[5m])', start, end, step: 60 } }`
  (unix seconds) → `data.result[].values` = `[ts, "value"]` pairs; the values are strings.
- **Grafana firing alerts**: `{ path: '/api/alertmanager/grafana/api/v2/alerts' }`.
- **Datadog metric**: `{ path: '/api/v1/query', params: { from, to, query: 'avg:system.cpu.user{*}' } }` → `series[].pointlist`.
- **Sentry unresolved issues**: `{ path: '/api/0/organizations/<org>/issues/', params: { query: 'is:unresolved', statsPeriod: '24h' } }`
  (keep the trailing slash; `<org>` is the slug from `/api/0/organizations/`).
- **PagerDuty triggered incidents**: `{ path: '/incidents', params: { 'statuses[]': 'triggered', limit: 25 } }` → `incidents[]`.
- **PostHog HogQL**: `{ path: '/api/projects/<id>/query/', params: { body: JSON.stringify({ query: { kind: 'HogQLQuery', query: 'select count() from events' } }) } }` → `{ columns, results }`.
- **Amplitude active users**: `{ path: '/api/2/users', params: { start: '20260101', end: '20260131' } }` → `data.series`.
- **Metabase saved question**: `{ path: '/api/card/<id>/query' }` → `data.cols`, `data.rows`.

Errors from the service (bad key, missing scope, unknown project) come back as
a thrown Error with the service's own message. Always render an error state.
