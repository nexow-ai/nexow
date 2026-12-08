// Monitoring and product-analytics services, read with the user's own key:
// Grafana, Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude and
// Metabase. All are REST-only (no candles): widgets call
// ctx.data.venueGet({ provider, path, params }) and the Nitro proxy
// (server/utils/serviceRest.ts) attaches the credential, picks the region host
// or the user's instance URL, and allows only reads.

import { serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider } from './lib/types'

export const grafana: MarketProvider = serviceRestProvider({
  id: 'grafana',
  name: 'Grafana',
  description:
    "Grafana dashboards, alerts and datasource queries from the user's own instance (Grafana Cloud or self-hosted, https). Read with ctx.data.venueGet({ provider: 'grafana', path: '/api/search', params: { type: 'dash-db' } }); alert rules at '/api/v1/provisioning/alert-rules', firing alerts at '/api/alertmanager/grafana/api/v2/alerts'. Datasource queries: path '/api/ds/query' with params.body = JSON.stringify({ from: 'now-6h', to: 'now', queries: [{ refId: 'A', datasource: { uid }, expr: 'up' }] }). Read-only: every other path is GET.",
  ping: { path: '/api/search', params: { limit: 1 } }
})

export const prometheus: MarketProvider = serviceRestProvider({
  id: 'prometheus',
  name: 'Prometheus',
  description:
    "PromQL against the user's Prometheus HTTP API (public https URL; optional Bearer token). Instant: ctx.data.venueGet({ provider: 'prometheus', path: '/api/v1/query', params: { query: 'up' } }); range: '/api/v1/query_range' with { query, start, end, step } (unix seconds). Alerts at '/api/v1/alerts', targets at '/api/v1/targets'. Responses are { status: 'success', data: { resultType, result } }.",
  ping: { path: '/api/v1/status/buildinfo' },
  checkPingResponse(data) {
    if ((data as { status?: string })?.status !== 'success') throw new Error('That URL did not answer as a Prometheus HTTP API')
  }
})

export const metabase: MarketProvider = serviceRestProvider({
  id: 'metabase',
  name: 'Metabase',
  description:
    "Saved questions and dashboards from the user's Metabase (https URL + an API key from Admin > Settings > Authentication > API keys). List questions: ctx.data.venueGet({ provider: 'metabase', path: '/api/card' }); run one: path '/api/card/<id>/query' (POST, no body needed) → { data: { cols, rows } }. Dashboards at '/api/dashboard/<id>'. Ad-hoc SQL is not allowed — save it as a question first.",
  ping: { path: '/api/database' }
})

export const datadog: MarketProvider = serviceRestProvider({
  id: 'datadog',
  name: 'Datadog',
  description:
    "Datadog metrics, monitors, events and logs (API key + application key, on the account's site). Metrics: ctx.data.venueGet({ provider: 'datadog', path: '/api/v1/query', params: { from, to, query: 'avg:system.cpu.user{*}' } }) (unix seconds). Monitors at '/api/v1/monitor', events at '/api/v2/events'. Log search: path '/api/v2/logs/events/search' with params.body = JSON.stringify({ filter: { query: 'status:error', from: 'now-15m', to: 'now' }, page: { limit: 25 } }).",
  ping: { path: '/api/v1/monitor', params: { page: 0, page_size: 1 } }
})

export const sentry: MarketProvider = serviceRestProvider({
  id: 'sentry',
  name: 'Sentry',
  description:
    "Sentry issues, events and release health (an auth token with read scopes; US or EU data region). Organizations: ctx.data.venueGet({ provider: 'sentry', path: '/api/0/organizations/' }); issues: '/api/0/organizations/<org>/issues/' with { query: 'is:unresolved', statsPeriod: '24h' }; projects at '/api/0/organizations/<org>/projects/'. Paths keep Sentry's trailing slash.",
  ping: { path: '/api/0/organizations/' }
})

export const pagerduty: MarketProvider = serviceRestProvider({
  id: 'pagerduty',
  name: 'PagerDuty',
  description:
    "PagerDuty incidents, services and on-call (a read-only REST API key; US or EU account). Open incidents: ctx.data.venueGet({ provider: 'pagerduty', path: '/incidents', params: { 'statuses[]': 'triggered' } }); on-call now: '/oncalls'; services: '/services'. Lists page with limit/offset.",
  ping: { path: '/services', params: { limit: 1 } }
})

export const posthog: MarketProvider = serviceRestProvider({
  id: 'posthog',
  name: 'PostHog',
  description:
    "PostHog product analytics (a personal API key with project:read and query:read; US or EU cloud). Projects: ctx.data.venueGet({ provider: 'posthog', path: '/api/projects/' }); HogQL: path '/api/projects/<id>/query/' with params.body = JSON.stringify({ query: { kind: 'HogQLQuery', query: 'select event, count() from events where timestamp > now() - interval 1 day group by event' } }) → { columns, results }. Saved insights at '/api/projects/<id>/insights/'.",
  ping: { path: '/api/projects/' }
})

export const amplitude: MarketProvider = serviceRestProvider({
  id: 'amplitude',
  name: 'Amplitude',
  description:
    "Amplitude Dashboard REST API (project API key + secret key; US or EU residency). Event types: ctx.data.venueGet({ provider: 'amplitude', path: '/api/2/events/list' }); segmentation: '/api/2/events/segmentation' with { e: JSON.stringify({ event_type: '_active' }), start: '20260101', end: '20260131' }; active users: '/api/2/users' with { start, end }. Dates are YYYYMMDD.",
  ping: { path: '/api/2/events/list' }
})

export const MONITORING_PROVIDERS: Record<string, MarketProvider> = {
  grafana,
  prometheus,
  metabase,
  datadog,
  sentry,
  pagerduty,
  posthog,
  amplitude
}
