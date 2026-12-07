// @vitest-environment node
//
// The read-only boundary of the monitoring/analytics proxies
// (server/utils/serviceRest.ts): which host a request may reach, how each
// service's credential is attached, and which paths/methods are allowed.
// Plus the client wiring (registry, catalog, proxy body).

import { describe, it, expect } from 'vitest'
import { SERVICE_REST, credentialRefusal, normalizeInstanceUrl, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { serviceRestBody } from '~/connections/providers/lib/serviceRest'
import { MONITORING_PROVIDERS } from '~/connections/providers/monitoring'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!

describe('hosts', () => {
  it('pins cloud services to their region table, defaulting to the first entry', () => {
    expect(resolveServiceRequest(spec('sentry'), { apiKey: 't', path: '/api/0/organizations/' }).url).toBe(
      'https://sentry.io/api/0/organizations/'
    )
    expect(resolveServiceRequest(spec('datadog'), { apiKey: 'k', secret: 's', region: 'eu1', path: '/api/v1/monitor' }).url).toBe(
      'https://api.datadoghq.eu/api/v1/monitor'
    )
    expect(() => resolveServiceRequest(spec('posthog'), { apiKey: 'k', region: 'evil.example', path: '/api/projects/' })).toThrow(
      /Unknown PostHog region/
    )
    // A baseUrl is ignored for a cloud service: the region table wins.
    expect(
      resolveServiceRequest(spec('pagerduty'), { apiKey: 'k', baseUrl: 'https://evil.example', path: '/services' }).url
    ).toBe('https://api.pagerduty.com/services')
    expect(resolveServiceRequest(spec('pagerduty'), { apiKey: 'k', path: '/services' }).userHost).toBe(false)
  })

  it('accepts a public https instance URL, keeping a sub-path', () => {
    expect(normalizeInstanceUrl(' https://ops.example.com/grafana/ ', 'Grafana')).toBe('https://ops.example.com/grafana')
    const req = resolveServiceRequest(spec('grafana'), { baseUrl: 'https://ops.example.com/grafana', path: '/api/search' })
    expect(req.url).toBe('https://ops.example.com/grafana/api/search')
    expect(req.userHost).toBe(true)
  })

  it('refuses http, credentials, queries and private or metadata hosts', () => {
    const bad = [
      ['', /Enter your Grafana URL/],
      ['http://ops.example.com', /must use https/],
      ['https://user:pw@ops.example.com', /credentials/],
      ['https://ops.example.com/?x=1', /query/],
      ['https://localhost:3000', /Private or local/],
      ['https://169.254.169.254', /Private or local/],
      ['https://10.0.0.5', /Private or local/],
      ['https://[::1]', /Private or local/],
      ['not a url', /https:\/\/host/]
    ] as const
    for (const [url, msg] of bad) expect(() => normalizeInstanceUrl(url, 'Grafana'), url).toThrow(msg)
  })
})

describe('credentials', () => {
  it('attaches each service its own way', () => {
    const h = (id: string, extra: Record<string, string> = {}) =>
      resolveServiceRequest(spec(id), { apiKey: 'KEY', secret: 'SEC', baseUrl: 'https://x.example.com', path: id === 'sentry' ? '/api/0/' : id === 'pagerduty' ? '/x' : id === 'prometheus' ? '/api/v1/x' : id === 'amplitude' ? '/api/2/x' : id === 'datadog' ? '/api/v1/x' : '/api/x', ...extra }).headers
    expect(h('grafana').Authorization).toBe('Bearer KEY')
    expect(h('sentry').Authorization).toBe('Bearer KEY')
    expect(h('posthog').Authorization).toBe('Bearer KEY')
    expect(h('pagerduty')).toMatchObject({ Authorization: 'Token token=KEY', Accept: 'application/vnd.pagerduty+json;version=2' })
    expect(h('datadog')).toMatchObject({ 'DD-API-KEY': 'KEY', 'DD-APPLICATION-KEY': 'SEC' })
    expect(h('amplitude').Authorization).toBe(`Basic ${btoa('KEY:SEC')}`)
    expect(h('metabase')['X-API-Key']).toBe('KEY')
  })

  it('lets Grafana and Prometheus run without a token, and requires the rest', () => {
    expect(resolveServiceRequest(spec('prometheus'), { baseUrl: 'https://p.example.com', path: '/api/v1/query' }).headers.Authorization).toBeUndefined()
    expect(() => resolveServiceRequest(spec('metabase'), { baseUrl: 'https://m.example.com', path: '/api/card' })).toThrow(/Missing Metabase API key/)
    expect(() => resolveServiceRequest(spec('sentry'), { path: '/api/0/' })).toThrow(/Missing Sentry API key/)
    expect(() => resolveServiceRequest(spec('datadog'), { apiKey: 'k', path: '/api/v1/monitor' })).toThrow(/Missing Datadog secret key/)
    expect(() => resolveServiceRequest(spec('amplitude'), { apiKey: 'k', path: '/api/2/users' })).toThrow(/Missing Amplitude secret key/)
  })
})

describe('read-only allow-list', () => {
  it('keeps GETs under the API prefix and refuses traversal and smuggled queries', () => {
    const s = spec('sentry')
    for (const path of ['/auth/login/', '//evil.example/x', '/api/0/../admin', '/api/0/%2e%2e/x', '/api/0/x?y=1', '/api/0/x#y', '/api/0/x\\y', 'api/0/x', '/api/0/a b']) {
      expect(() => resolveServiceRequest(s, { apiKey: 'k', path }), path).toThrow()
    }
    expect(() => resolveServiceRequest(spec('prometheus'), { baseUrl: 'https://p.example.com', path: '/-/quit' })).toThrow(/allow-list/)
  })

  it('POSTs only the listed read queries, with params.body parsed as a JSON object', () => {
    const q = JSON.stringify({ query: { kind: 'HogQLQuery', query: 'select 1' } })
    const req = resolveServiceRequest(spec('posthog'), { apiKey: 'k', path: '/api/projects/123/query/', params: { body: q } })
    expect(req.method).toBe('POST')
    expect(req.body).toEqual({ query: { kind: 'HogQLQuery', query: 'select 1' } })
    expect(req.url).toBe('https://us.posthog.com/api/projects/123/query/')

    const card = resolveServiceRequest(spec('metabase'), { apiKey: 'k', baseUrl: 'https://m.example.com', path: '/api/card/7/query' })
    expect(card).toMatchObject({ method: 'POST', body: {} })

    expect(resolveServiceRequest(spec('datadog'), { apiKey: 'k', secret: 's', path: '/api/v2/logs/events/search', params: { body: '{}' } }).method).toBe('POST')
    expect(resolveServiceRequest(spec('grafana'), { baseUrl: 'https://g.example.com', path: '/api/ds/query', params: { body: '{"queries":[]}' } }).method).toBe('POST')
  })

  it('refuses a body on GET paths and malformed or oversized bodies', () => {
    expect(() => resolveServiceRequest(spec('posthog'), { apiKey: 'k', path: '/api/projects/', params: { body: '{}' } })).toThrow(/takes no body/)
    for (const body of ['not json', '[1]', 'null', '"x"']) {
      expect(() => resolveServiceRequest(spec('posthog'), { apiKey: 'k', path: '/api/projects/1/query/', params: { body } }), body).toThrow(/params.body/)
    }
    expect(() =>
      resolveServiceRequest(spec('posthog'), { apiKey: 'k', path: '/api/projects/1/query/', params: { body: JSON.stringify({ q: 'x'.repeat(32_001) }) } })
    ).toThrow(/too large/)
  })

  it('caps params', () => {
    const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`p${i}`, i]))
    expect(() => resolveServiceRequest(spec('sentry'), { apiKey: 'k', path: '/api/0/', params: many })).toThrow(/Too many/)
    expect(() => resolveServiceRequest(spec('sentry'), { apiKey: 'k', path: '/api/0/', params: { q: 'x'.repeat(2001) } })).toThrow(/too long/)
  })
})

describe('credentialRefusal', () => {
  it('names the service and carries its reason from whichever field it uses', () => {
    expect(credentialRefusal('Sentry', 401, { detail: 'Invalid token' })).toBe('Sentry rejected the credentials (401) — Invalid token')
    expect(credentialRefusal('Datadog', 403, { errors: ['Forbidden'] })).toBe(
      "Datadog refused access (403): check the key's scopes — Forbidden"
    )
    expect(credentialRefusal('Amplitude', 403, { error: { message: 'Unspecified Error', metadata: { details: 'Invalid API Key' } } })).toMatch(
      /— Invalid API Key$/
    )
    expect(credentialRefusal('PagerDuty', 401, undefined)).toBe('PagerDuty rejected the credentials (401)')
  })
})

describe('client wiring', () => {
  const ids = ['grafana', 'prometheus', 'metabase', 'datadog', 'sentry', 'pagerduty', 'posthog', 'amplitude']

  it('sends the connection region, URL and secret with the key', () => {
    expect(serviceRestBody(' k ', { region: 'eu', secret: 's', baseUrl: '' }, '/x', { a: 1 })).toEqual({
      apiKey: 'k',
      secret: 's',
      baseUrl: undefined,
      region: 'eu',
      path: '/x',
      params: { a: 1 }
    })
  })

  it('registers every service, available in the catalog with its docs and a proxy spec', () => {
    for (const id of ids) {
      expect(PROVIDERS[id], id).toBe(MONITORING_PROVIDERS[id])
      expect(typeof PROVIDERS[id]?.restGet, id).toBe('function')
      expect(SERVICE_REST[id], id).toBeTruthy()
      const v = getVenue(id)
      expect(v?.status, id).toBe('available')
      expect(v?.docs, id).toEqual(['monitoring/MONITORING.md'])
      const keys = (v?.auth?.fields ?? []).map((f) => f.key)
      expect(keys, id).toContain('apiKey')
      expect(keys.includes('region'), id).toBe(!!SERVICE_REST[id]!.regions)
      expect(keys.includes('baseUrl'), id).toBe(!SERVICE_REST[id]!.regions)
      expect(keys.includes('secret'), id).toBe(!!SERVICE_REST[id]!.secretRequired)
    }
  })

  it('offers exactly the regions the proxy knows', () => {
    for (const id of ids) {
      const regions = SERVICE_REST[id]!.regions
      if (!regions) continue
      const field = getVenue(id)?.auth?.fields?.find((f) => f.key === 'region')
      expect((field?.options ?? []).map((o) => o.value).sort(), id).toEqual(Object.keys(regions).sort())
    }
  })
})
