// @vitest-environment node
//
// The read-only boundary of the keyed API connectors (server/utils/apiConnectorSpecs.ts
// on top of server/utils/serviceRest.ts): where the user's credential goes, that a
// widget can never replace or redirect it, and that nothing but the listed reads is
// reachable.

import { describe, it, expect } from 'vitest'
import { SERVICE_REST, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { basicPair } from '~~/server/utils/apiConnectorSpecs'

const spec = (id: string) => SERVICE_REST[id]!
const basic = (h: Record<string, string>) => atob(h.Authorization!.replace(/^Basic /, ''))

describe('API connector credentials', () => {
  it('puts a header key where the vendor wants it', () => {
    const r = resolveServiceRequest(spec('holded'), { apiKey: 'k1', path: '/api/invoicing/v1/contacts' })
    expect(r.url).toBe('https://api.holded.com/api/invoicing/v1/contacts')
    expect(r.headers.key).toBe('k1')
  })

  it('sets a query key AFTER the caller params, so a widget cannot swap it', () => {
    const r = resolveServiceRequest(spec('pipedrive'), {
      apiKey: 'mine',
      path: '/v1/deals',
      params: { api_token: 'someone-else', status: 'open' }
    })
    const u = new URL(r.url)
    expect(u.searchParams.get('api_token')).toBe('mine')
    expect(u.searchParams.get('status')).toBe('open')
  })

  it('builds Basic auth per vendor: key pair, fixed user, fixed password, account user, /token suffix', () => {
    expect(basic(resolveServiceRequest(spec('jira'), { apiKey: 'a@b.co', secret: 'tok', account: 'acme', path: '/rest/api/3/project/search' }).headers)).toBe('a@b.co:tok')
    expect(basic(resolveServiceRequest(spec('mailgun'), { apiKey: 'key-1', path: '/v3/domains' }).headers)).toBe('api:key-1')
    expect(basic(resolveServiceRequest(spec('freshdesk'), { apiKey: 'fd', account: 'acme', path: '/api/v2/tickets' }).headers)).toBe('fd:X')
    expect(basic(resolveServiceRequest(spec('twilio'), { apiKey: 'auth', account: 'AC123', path: '/2010-04-01/Accounts/{account}/Messages.json' }).headers)).toBe('AC123:auth')
    expect(basic(resolveServiceRequest(spec('zendesk'), { apiKey: 'a@b.co', secret: 'tok', account: 'acme', path: '/api/v2/tickets.json' }).headers)).toBe('a@b.co/token:tok')
    expect(basicPair({ in: 'basic', keyUrl: '', fields: [] }, 'user:pass', '', '')).toBe('user:pass')
  })

  it('sends a second credential to its own header (Twitch client id + app token)', () => {
    const r = resolveServiceRequest(spec('twitch'), { apiKey: 'cid', secret: 'tok', path: '/helix/streams' })
    expect(r.headers['Client-Id']).toBe('cid')
    expect(r.headers.Authorization).toBe('Bearer tok')
  })

  it('requires every credential the vendor needs', () => {
    expect(() => resolveServiceRequest(spec('pipedrive'), { path: '/v1/deals' })).toThrow(/API key/)
    expect(() => resolveServiceRequest(spec('jira'), { apiKey: 'a', account: 'acme', path: '/rest/api/3/project/search' })).toThrow(/secret/)
    expect(() => resolveServiceRequest(spec('jira'), { apiKey: 'a', secret: 'b', path: '/rest/api/3/project/search' })).toThrow(/Site/)
  })
})

describe('API connector accounts', () => {
  it('puts a host account in ONE label of the vendor domain, and nothing else', () => {
    expect(resolveServiceRequest(spec('zendesk'), { apiKey: 'a', secret: 'b', account: 'acme', path: '/api/v2/tickets.json' }).url).toBe(
      'https://acme.zendesk.com/api/v2/tickets.json'
    )
    for (const account of ['evil.com/x', 'evil.com#', 'a.b', 'acme.zendesk.com', '-acme', 'a b', 'x@evil.com']) {
      expect(() => resolveServiceRequest(spec('zendesk'), { apiKey: 'a', secret: 'b', account, path: '/api/v2/tickets.json' }), account).toThrow()
    }
  })

  it('never follows a redirect off an account host', () => {
    const r = resolveServiceRequest(spec('zendesk'), { apiKey: 'a', secret: 'b', account: 'acme', path: '/api/v2/tickets.json' })
    expect(r.userHost).toBe(false)
  })

  it('fills {account} in a path, URL-encoded, and in the query and headers', () => {
    const big = resolveServiceRequest(spec('bigcommerce'), { apiKey: 'k', account: 'abc123', path: '/stores/{account}/v3/catalog/products' })
    expect(big.url).toBe('https://api.bigcommerce.com/stores/abc123/v3/catalog/products')
    const g = resolveServiceRequest(spec('google_search'), { apiKey: 'k', account: '0175:omuauf', path: '/customsearch/v1', params: { q: 'x', cx: 'other' } })
    expect(new URL(g.url).searchParams.get('cx')).toBe('0175:omuauf')
    expect(new URL(g.url).searchParams.get('key')).toBe('k')
    const h = resolveServiceRequest(spec('harvest'), { apiKey: 'k', account: '123456', path: '/v2/projects' })
    expect(h.headers['Harvest-Account-Id']).toBe('123456')
    expect(() => resolveServiceRequest(spec('bigcommerce'), { apiKey: 'k', account: '../x', path: '/stores/{account}/v3/catalog/products' })).toThrow()
  })
})

describe('API connectors stay read-only', () => {
  it('refuses paths outside the documented API families', () => {
    expect(() => resolveServiceRequest(spec('holded'), { apiKey: 'k', path: '/other/thing' })).toThrow(/allow-list/)
    expect(() => resolveServiceRequest(spec('vercel'), { apiKey: 'k', path: '/../v9/projects' })).toThrow()
  })

  it('sends a POST only to the listed read queries, never to a create endpoint', () => {
    const q = resolveServiceRequest(spec('plausible'), { apiKey: 'k', path: '/api/v2/query', params: { body: JSON.stringify({ site_id: 'x.com', metrics: ['visitors'], date_range: '7d' }) } })
    expect(q.method).toBe('POST')
    // Pipedrive can CREATE deals with POST /v1/deals: the proxy only ever GETs it, body refused.
    expect(() => resolveServiceRequest(spec('pipedrive'), { apiKey: 'k', path: '/v1/deals', params: { body: '{"title":"x"}' } })).toThrow(/takes no body/)
    expect(resolveServiceRequest(spec('pipedrive'), { apiKey: 'k', path: '/v1/deals' }).method).toBe('GET')
  })

  it('accepts an array body only where the vendor reads with one', () => {
    const t = resolveServiceRequest(spec('track17'), { apiKey: 'k', path: '/track/v2.2/gettrackinfo', params: { body: JSON.stringify([{ number: '1Z' }]) } })
    expect(t.body).toEqual([{ number: '1Z' }])
    expect(() => resolveServiceRequest(spec('plausible'), { apiKey: 'k', path: '/api/v2/query', params: { body: '[1]' } })).toThrow(/JSON object/)
  })
})
