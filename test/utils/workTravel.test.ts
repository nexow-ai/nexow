// @vitest-environment node
//
// Duffel, FlightAware, Football-Data, GitHub, Airtable, HubSpot and
// Microsoft 365 on the services proxy: hosts, credentials and the read-only
// rules, plus Microsoft's per-tenant client-credentials exchange.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { SERVICE_REST, handleServiceRest, msTenant, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { checkGraphqlResponse, serviceRestBody } from '~/connections/providers/lib/serviceRest'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!
const post = (id: string, path: string, body: unknown, extra: Record<string, unknown> = {}) =>
  resolveServiceRequest(spec(id), { apiKey: 'k', secret: 's', tenant: 'contoso.onmicrosoft.com', path, params: { body: JSON.stringify(body) }, ...extra })

describe('Duffel', () => {
  it('searches flights as a POST with the version header, but never books', () => {
    const r = resolveServiceRequest(spec('duffel'), {
      apiKey: 'duffel_test_1',
      path: '/air/offer_requests',
      params: { return_offers: 'true', body: JSON.stringify({ data: { slices: [], passengers: [] } }) }
    })
    expect(r).toMatchObject({ method: 'POST', url: 'https://api.duffel.com/air/offer_requests?return_offers=true' })
    expect(r.headers).toMatchObject({ Authorization: 'Bearer duffel_test_1', 'Duffel-Version': 'v2' })
    expect(() => post('duffel', '/air/orders', { data: {} })).toThrow(/takes no body/)
    expect(() => post('duffel', '/air/payments', { data: {} })).toThrow()
    expect(() => post('duffel', '/air/offer_requests', { data: {}, type: 'instant' })).toThrow(/not allowed/)
  })
})

describe('FlightAware and Football-Data', () => {
  it('attach their key headers and only GET', () => {
    expect(resolveServiceRequest(spec('flightaware'), { apiKey: 'fa', path: '/aeroapi/flights/UAL1' }).headers['x-apikey']).toBe('fa')
    expect(() => post('flightaware', '/aeroapi/alerts', {})).toThrow()
    const f = resolveServiceRequest(spec('football_data'), { apiKey: 'fd', path: '/v4/competitions/PL/matches' })
    expect(f.url).toBe('https://api.football-data.org/v4/competitions/PL/matches')
    expect(f.headers['X-Auth-Token']).toBe('fd')
  })
})

describe('GitHub, Airtable, HubSpot', () => {
  // The read proxy stays read-only; changes and MCP are server/utils/github.ts.
  it('GitHub: any GET, GraphQL queries only', () => {
    const r = resolveServiceRequest(spec('github'), { apiKey: 'ghp', path: '/repos/o/r/pulls' })
    expect(r.headers).toMatchObject({ Authorization: 'Bearer ghp', 'X-GitHub-Api-Version': '2022-11-28' })
    expect(post('github', '/graphql', { query: '{ viewer { login } }' }).method).toBe('POST')
    expect(() => post('github', '/graphql', { query: 'mutation { addStar(input: {}) { clientMutationId } }' })).toThrow(/read-only/)
    expect(() => post('github', '/repos/o/r/issues', { title: 'x' })).toThrow(/takes no body/)
  })
  it('Airtable: GET under /v0 only', () => {
    expect(resolveServiceRequest(spec('airtable'), { apiKey: 'pat', path: '/v0/appX/Trades' }).url).toBe('https://api.airtable.com/v0/appX/Trades')
    expect(() => post('airtable', '/v0/appX/Trades', { records: [] })).toThrow(/takes no body/)
  })
  it('HubSpot: search and batch read are the only POSTs', () => {
    expect(post('hubspot', '/crm/v3/objects/deals/search', { limit: 10 }).method).toBe('POST')
    expect(post('hubspot', '/crm/v3/objects/contacts/batch/read', { inputs: [] }).method).toBe('POST')
    for (const path of ['/crm/v3/objects/deals', '/crm/v3/objects/deals/batch/create', '/crm/v3/objects/deals/batch/archive']) {
      expect(() => post('hubspot', path, {}), path).toThrow()
    }
  })
  it('GraphQL errors in a 200 throw', () => {
    expect(() => checkGraphqlResponse('GitHub')({ errors: [{ message: 'Bad' }] })).toThrow('GitHub: Bad')
    expect(() => checkGraphqlResponse('GitHub')({ data: {} })).not.toThrow()
  })
})

describe('Microsoft 365', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('validates the tenant', () => {
    expect(msTenant('contoso.onmicrosoft.com')).toBe('contoso.onmicrosoft.com')
    expect(msTenant('72f988bf-86f1-41af-91ab-2d7cd011db47')).toBe('72f988bf-86f1-41af-91ab-2d7cd011db47')
    for (const bad of ['', 'evil.com/x', 'a..b', 'x?y']) expect(() => msTenant(bad), bad).toThrow(/tenant/)
  })
  it('sends the tenant from the connection meta', () => {
    expect(serviceRestBody('k', { tenantId: ' t1.onmicrosoft.com ' }, '/v1.0/users')).toMatchObject({ tenant: 't1.onmicrosoft.com' })
  })
  it('gets an app-only token from the tenant endpoint with the Graph scope', async () => {
    const calls: { url: string; body?: unknown; auth?: string }[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts: { body?: unknown; headers: Record<string, string> }) => {
        calls.push({ url, body: opts.body, auth: opts.headers.Authorization })
        return url.includes('login.microsoftonline.com') ? { access_token: 'eyJ', expires_in: 3599 } : { value: [] }
      })
    )
    await handleServiceRest('microsoft365', { apiKey: 'client-ms', secret: 'sec', tenant: 'contoso.onmicrosoft.com', path: '/v1.0/users', params: { $top: 1 } })
    expect(calls[0]).toMatchObject({
      url: 'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token',
      body: 'grant_type=client_credentials&scope=https%3A%2F%2Fgraph.microsoft.com%2F.default'
    })
    expect(calls[1]).toMatchObject({ url: 'https://graph.microsoft.com/v1.0/users?%24top=1', auth: 'Bearer eyJ' })
  })
  it('refuses writes and other API versions', () => {
    expect(() => post('microsoft365', '/v1.0/users/a/sendMail', { message: {} })).toThrow()
    expect(() => resolveServiceRequest(spec('microsoft365'), { apiKey: 'a', secret: 'b', tenant: 't.com', path: '/beta/users' })).toThrow(/allow-list/)
  })
})

describe('catalog wiring', () => {
  it('adds the seven venues as available services with docs', () => {
    for (const id of ['duffel', 'flightaware', 'football_data', 'github', 'airtable', 'hubspot', 'microsoft365']) {
      expect(PROVIDERS[id], id).toBeDefined()
      const v = getVenue(id)!
      expect(v.status, id).toBe('available')
      expect(v.kind, id).toBe('service')
      expect(v.docs, id).toEqual(['work_travel/WORK_TRAVEL.md'])
    }
    expect(getVenue('microsoft365')!.auth!.fields.map((f) => f.key)).toEqual(['tenantId', 'apiKey', 'secret'])
  })
})
