// @vitest-environment node
//
// Stripe, Wise, PayPal, Adyen and Plaid on the services proxy: hosts, how each
// credential is attached, the read-only allow-lists (no money can move), the
// PayPal client-credentials exchange and the Plaid access-token body.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { SERVICE_REST, clientCredentialsToken, handleServiceRest, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { plaid, plaidBody } from '~/connections/providers/payments'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!

describe('Stripe', () => {
  it('reads with the key as Bearer, GET only', () => {
    const r = resolveServiceRequest(spec('stripe'), { apiKey: 'rk_test_1', path: '/v1/charges', params: { limit: 10 } })
    expect(r).toMatchObject({ url: 'https://api.stripe.com/v1/charges?limit=10', method: 'GET' })
    expect(r.headers.Authorization).toBe('Bearer rk_test_1')
  })
  it('refuses every write', () => {
    const s = spec('stripe')
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/v1/refunds', params: { body: '{"charge":"ch_1"}' } })).toThrow(/takes no body/)
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/v1/payouts', params: { body: '{}' } })).toThrow()
    expect(() => resolveServiceRequest(s, { apiKey: 'k', path: '/v1/transfers' })).toThrow(/allow-list/)
    expect(() => resolveServiceRequest(s, { apiKey: '', path: '/v1/balance' })).toThrow(/Missing Stripe/)
  })
})

describe('Wise', () => {
  it('picks live or sandbox and only reads', () => {
    expect(resolveServiceRequest(spec('wise'), { apiKey: 't', path: '/v2/profiles' }).url).toBe('https://api.wise.com/v2/profiles')
    expect(resolveServiceRequest(spec('wise'), { apiKey: 't', region: 'sandbox', path: '/v4/profiles/1/balances', params: { types: 'STANDARD' } }).url).toBe(
      'https://api.wise-sandbox.com/v4/profiles/1/balances?types=STANDARD'
    )
    // Creating a transfer or funding it is a POST: refused.
    expect(() => resolveServiceRequest(spec('wise'), { apiKey: 't', path: '/v1/transfers', params: { body: '{}' } })).toThrow(/takes no body/)
    expect(() => resolveServiceRequest(spec('wise'), { apiKey: 't', path: '/v3/quotes' })).toThrow(/allow-list/)
  })
})

describe('Adyen', () => {
  it('reads the Management API with X-API-Key', () => {
    const r = resolveServiceRequest(spec('adyen'), { apiKey: 'AQE', region: 'test', path: '/v3/me' })
    expect(r.url).toBe('https://management-test.adyen.com/v3/me')
    expect(r.headers['X-API-Key']).toBe('AQE')
    expect(() => resolveServiceRequest(spec('adyen'), { apiKey: 'k', path: '/v3/merchants/M/stores', params: { body: '{}' } })).toThrow()
  })
})

describe('Plaid', () => {
  const s = spec('plaid')
  it('sends the keys as headers and allows only read POSTs', () => {
    const r = resolveServiceRequest(s, { apiKey: 'cid', secret: 'sec', region: 'sandbox', path: '/accounts/get', params: { body: '{"access_token":"access-sandbox-1"}' } })
    expect(r).toMatchObject({ url: 'https://sandbox.plaid.com/accounts/get', method: 'POST' })
    expect(r.headers).toMatchObject({ 'PLAID-CLIENT-ID': 'cid', 'PLAID-SECRET': 'sec' })
    for (const path of ['/link/token/create', '/item/public_token/exchange', '/transfer/create', '/item/remove', '/sandbox/item/fire_webhook', '/accounts/get/x']) {
      expect(() => resolveServiceRequest(s, { apiKey: 'c', secret: 's', path, params: { body: '{}' } }), path).toThrow()
    }
    expect(() => resolveServiceRequest(s, { apiKey: 'c', secret: 's', path: '/accounts/get', params: { body: '{"secret":"other"}' } })).toThrow(/not allowed/)
  })
  it('adds the connection access token unless the widget passed one', () => {
    expect(JSON.parse(plaidBody(undefined, 'tok'))).toEqual({ access_token: 'tok' })
    expect(JSON.parse(plaidBody('{"count":10}', 'tok'))).toEqual({ count: 10, access_token: 'tok' })
    expect(JSON.parse(plaidBody('{"access_token":"other"}', 'tok'))).toEqual({ access_token: 'other' })
    expect(() => plaidBody('[1]', 'tok')).toThrow(/JSON object/)
  })
  it('validate needs an access token', async () => {
    await expect(plaid.validate!({ apiKey: 'c', meta: { secret: 's' } } as never)).rejects.toThrow(/access token/)
  })
})

describe('PayPal client credentials', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('exchanges the client ID + secret once, then reuses the token', async () => {
    const calls: { url: string; auth?: string }[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts: { headers: Record<string, string> }) => {
        calls.push({ url, auth: opts.headers.Authorization })
        if (url.endsWith('/v1/oauth2/token')) return { access_token: 'A21', expires_in: 32400 }
        return { items: [] }
      })
    )
    const body = { apiKey: 'cid-reuse', secret: 'sec', region: 'sandbox', path: '/v1/catalogs/products', params: { page_size: 1 } }
    await handleServiceRest('paypal', body)
    await handleServiceRest('paypal', body)
    expect(calls.map((c) => c.url)).toEqual([
      'https://api-m.sandbox.paypal.com/v1/oauth2/token',
      'https://api-m.sandbox.paypal.com/v1/catalogs/products?page_size=1',
      'https://api-m.sandbox.paypal.com/v1/catalogs/products?page_size=1'
    ])
    expect(calls[0]!.auth).toBe(`Basic ${btoa('cid-reuse:sec')}`)
    expect(calls[1]!.auth).toBe('Bearer A21')
  })

  it('turns a refused exchange into a readable 401', async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    vi.stubGlobal(
      '$fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('401'), { statusCode: 401, data: { error: 'invalid_client', error_description: 'Client Authentication failed' } })
      })
    )
    await expect(clientCredentialsToken({ url: 'https://api-m.paypal.com/v1/oauth2/token', clientId: 'bad', clientSecret: 'x' }, 'PayPal')).rejects.toThrow(
      'PayPal rejected the client ID / secret (401) — Client Authentication failed'
    )
  })

  it('refuses writes before any exchange', () => {
    expect(() => resolveServiceRequest(spec('paypal'), { apiKey: 'c', secret: 's', path: '/v2/checkout/orders', params: { body: '{}' } })).toThrow()
    expect(() => resolveServiceRequest(spec('paypal'), { apiKey: 'c', secret: 's', path: '/v1/payments/payouts' })).toThrow(/allow-list/)
    expect(() => resolveServiceRequest(spec('paypal'), { apiKey: 'c', path: '/v1/reporting/balances' })).toThrow(/secret/)
  })
})

describe('catalog wiring', () => {
  it('makes the five venues available with docs; Revolut follows in financeExtras', () => {
    for (const id of ['stripe', 'wise', 'paypal', 'adyen', 'plaid']) {
      expect(PROVIDERS[id], id).toBeDefined()
      const v = getVenue(id)!
      expect(v.status, id).toBe('available')
      expect(v.docs, id).toEqual(['payments/PAYMENTS.md'])
      expect(v.trading, id).toBe(false)
    }
    expect(getVenue('plaid')!.auth!.fields.map((f) => f.key)).toEqual(['region', 'apiKey', 'secret', 'accessToken'])
    expect(getVenue('revolut')!.status).toBe('available')
  })
})
