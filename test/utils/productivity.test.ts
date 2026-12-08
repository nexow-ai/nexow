// @vitest-environment node
//
// Notion, Linear and Slack on the services proxy: the read-only guards
// (Notion's POST reads, Linear's no-mutation rule, Slack's exact method list),
// the response checks and the Slack feed mapping, plus catalog wiring.

import { describe, it, expect } from 'vitest'
import { SERVICE_REST, SLACK_READ_METHODS, assertGraphqlRead, credentialRefusal, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { checkLinearResponse, checkSlackResponse, mapSlackMessage } from '~/connections/providers/productivity'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

describe('Notion', () => {
  const s = SERVICE_REST.notion!
  it('sends the token and the pinned API version', () => {
    const r = resolveServiceRequest(s, { apiKey: 'ntn_x', path: '/v1/users/me' })
    expect(r.url).toBe('https://api.notion.com/v1/users/me')
    expect(r.headers).toMatchObject({ Authorization: 'Bearer ntn_x', 'Notion-Version': '2022-06-28' })
  })
  it('allows search and database query as POST reads, nothing else', () => {
    expect(resolveServiceRequest(s, { apiKey: 'k', path: '/v1/search', params: { body: '{"query":"x"}' } }).method).toBe('POST')
    expect(resolveServiceRequest(s, { apiKey: 'k', path: '/v1/databases/abc-123/query', params: { body: '{}' } }).method).toBe('POST')
    // Creating a page or updating one are POST/PATCH elsewhere: refused.
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/v1/pages', params: { body: '{}' } })).toThrow()
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/v1/pages/abc', params: { body: '{}' } })).toThrow(/takes no body/)
  })
})

describe('Linear', () => {
  const s = SERVICE_REST.linear!
  it('posts read queries with the raw personal key', () => {
    const r = resolveServiceRequest(s, { apiKey: 'lin_api_x', path: '/graphql', params: { body: JSON.stringify({ query: '{ viewer { id } }' }) } })
    expect(r).toMatchObject({ url: 'https://api.linear.app/graphql', method: 'POST', headers: { Authorization: 'lin_api_x' } })
  })
  it('refuses mutations, subscriptions, extra fields and GETs', () => {
    for (const q of ['mutation { issueCreate(input: {}) { success } }', 'subscription { x }', '# mutation\n{ viewer { id } }', 'MUTATION{a}']) {
      expect(() => assertGraphqlRead({ query: q }, 'Linear'), q).toThrow(/read-only/)
    }
    expect(() => assertGraphqlRead({ query: '' }, 'Linear')).toThrow(/needs a GraphQL query/)
    expect(() => assertGraphqlRead({ query: '{ a }', extensions: {} }, 'Linear')).toThrow(/not allowed/)
    expect(() => assertGraphqlRead({ query: '{ mutationsCount }', variables: {} }, 'Linear')).not.toThrow()
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/graphql' })).toThrow(/needs a GraphQL query/)
    expect(() =>
      resolveServiceRequest(s, { apiKey: 'k', path: '/graphql', params: { body: JSON.stringify({ query: 'mutation { a }' }) } })
    ).toThrow(/read-only/)
  })
  it('names the reason of a refused key from GraphQL errors', () => {
    expect(credentialRefusal('Linear', 401, { errors: [{ message: 'Authentication required, not authenticated' }] })).toBe(
      'Linear rejected the credentials (401) — Authentication required, not authenticated'
    )
  })
  it('turns GraphQL errors without data into an Error', () => {
    expect(() => checkLinearResponse({ errors: [{ message: 'Authentication required' }] })).toThrow(/Linear: Authentication required/)
    expect(() => checkLinearResponse({ data: { viewer: { id: '1' } } })).not.toThrow()
  })
})

describe('Slack', () => {
  const s = SERVICE_REST.slack!
  it('reaches only the exact read methods', () => {
    for (const m of SLACK_READ_METHODS) expect(() => resolveServiceRequest(s, { apiKey: 'xoxb', path: `/api/${m}` }), m).not.toThrow()
    for (const m of ['chat.postMessage', 'conversations.create', 'users.listX', 'conversations.history/x', 'files.upload']) {
      expect(() => resolveServiceRequest(s, { apiKey: 'xoxb', path: `/api/${m}` }), m).toThrow(/allow-list/)
    }
    expect(resolveServiceRequest(s, { apiKey: 'xoxb-1', path: '/api/auth.test' }).headers.Authorization).toBe('Bearer xoxb-1')
  })
  it('turns ok:false into an Error naming a missing scope', () => {
    expect(() => checkSlackResponse({ ok: false, error: 'invalid_auth' })).toThrow('Slack refused the request: invalid_auth')
    expect(() => checkSlackResponse({ ok: false, error: 'missing_scope', needed: 'channels:history' })).toThrow(/needs the channels:history scope/)
    expect(() => checkSlackResponse({ ok: true })).not.toThrow()
  })
  it('maps messages to feed items and drops join notices', () => {
    expect(
      mapSlackMessage({ ts: '1700000000.000200', user: 'U1', text: 'deployed', reply_count: 2, reactions: [{ count: 3 }, { count: 1 }] }, 'C1')
    ).toEqual({
      id: '1700000000.000200',
      provider: 'slack',
      author: 'U1',
      channel: 'C1',
      text: 'deployed',
      createdAt: 1700000000,
      url: undefined,
      metrics: { replies: 2, likes: 4 }
    })
    expect(mapSlackMessage({ ts: '1', subtype: 'channel_join' }, 'C1')).toBeNull()
    expect(mapSlackMessage({ text: 'x' }, 'C1')).toBeNull()
    expect(mapSlackMessage({ ts: '5.1', channel: { id: 'C9', name: 'ops' }, permalink: 'https://x.slack.com/p' }, '')).toMatchObject({
      channel: 'ops',
      url: 'https://x.slack.com/p'
    })
  })
})

describe('catalog and registry', () => {
  it('registers the three with docs and a single token field', () => {
    for (const id of ['notion', 'linear', 'slack']) {
      expect(PROVIDERS[id]?.id, id).toBe(id)
      expect(typeof PROVIDERS[id]?.restGet, id).toBe('function')
      const v = getVenue(id)
      expect(v?.status, id).toBe('available')
      expect(v?.docs, id).toEqual(['productivity/PRODUCTIVITY.md'])
      expect((v?.auth?.fields ?? []).map((f) => f.key), id).toEqual(['apiKey'])
    }
    expect(typeof PROVIDERS.slack?.fetchFeed).toBe('function')
  })
})
