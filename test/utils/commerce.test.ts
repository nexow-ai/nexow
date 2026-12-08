// @vitest-environment node
//
// Shopify, WooCommerce, eBay and Etsy on the services proxy: hosts, how each
// credential is attached, the read-only rules and eBay's scoped
// client-credentials exchange.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { SERVICE_REST, credentialRefusal, handleServiceRest, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!

describe('Shopify', () => {
  const s = spec('shopify')
  const base = { apiKey: 'shpat_1', baseUrl: 'https://acme.myshopify.com' }
  it('only reaches *.myshopify.com, with the Admin token header', () => {
    const r = resolveServiceRequest(s, { ...base, path: '/admin/api/2026-10/orders.json', params: { status: 'any' } })
    expect(r.url).toBe('https://acme.myshopify.com/admin/api/2026-10/orders.json?status=any')
    expect(r.headers['X-Shopify-Access-Token']).toBe('shpat_1')
    expect(() => resolveServiceRequest(s, { ...base, baseUrl: 'https://shop.acme.com', path: '/admin/api/2026-10/shop.json' })).toThrow(/workspace URL|myshopify/)
  })
  it('allows GraphQL queries but refuses mutations and REST writes', () => {
    const gql = (query: string) =>
      resolveServiceRequest(s, { ...base, path: '/admin/api/2026-10/graphql.json', params: { body: JSON.stringify({ query }) } })
    expect(gql('{ shop { name } }').method).toBe('POST')
    expect(() => gql('mutation { productDelete(input: { id: "1" }) { deletedProductId } }')).toThrow(/read-only/)
    expect(() => resolveServiceRequest(s, { ...base, path: '/admin/api/2026-10/products.json', params: { body: '{}' } })).toThrow(/takes no body/)
  })
})

describe('WooCommerce', () => {
  it('uses Basic auth on the store URL, GET under wc/v3 only', () => {
    const s = spec('woocommerce')
    const r = resolveServiceRequest(s, { apiKey: 'ck_1', secret: 'cs_1', baseUrl: 'https://shop.example.com', path: '/wp-json/wc/v3/orders' })
    expect(r.url).toBe('https://shop.example.com/wp-json/wc/v3/orders')
    expect(r.headers.Authorization).toBe(`Basic ${btoa('ck_1:cs_1')}`)
    expect(r.userHost).toBe(true)
    expect(() => resolveServiceRequest(s, { apiKey: 'k', secret: 's', baseUrl: 'https://localhost', path: '/wp-json/wc/v3/orders' })).toThrow()
    expect(() => resolveServiceRequest(s, { apiKey: 'k', secret: 's', baseUrl: 'https://shop.example.com', path: '/wp-json/wp/v2/users' })).toThrow(/allow-list/)
  })
})

describe('Etsy', () => {
  it('joins keystring and shared secret in x-api-key', () => {
    const r = resolveServiceRequest(spec('etsy'), { apiKey: 'key', secret: 'sec', path: '/v3/application/listings/active', params: { keywords: 'mug' } })
    expect(r.url).toBe('https://openapi.etsy.com/v3/application/listings/active?keywords=mug')
    expect(r.headers['x-api-key']).toBe('key:sec')
    expect(() => resolveServiceRequest(spec('etsy'), { apiKey: 'k', secret: 's', path: '/v3/application/shops/1/receipts', params: { body: '{}' } })).toThrow()
  })
})

describe('eBay', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('mints an application token with the base scope, then searches', async () => {
    const calls: { url: string; body?: unknown; auth?: string }[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts: { body?: unknown; headers: Record<string, string> }) => {
        calls.push({ url, body: opts.body, auth: opts.headers.Authorization })
        return url.endsWith('/oauth2/token') ? { access_token: 'v^1', expires_in: 7200 } : { itemSummaries: [] }
      })
    )
    await handleServiceRest('ebay', { apiKey: 'app-ebay-test', secret: 'cert', path: '/buy/browse/v1/item_summary/search', params: { q: 'watch' } })
    expect(calls[0]).toMatchObject({
      url: 'https://api.ebay.com/identity/v1/oauth2/token',
      body: 'grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope'
    })
    expect(calls[1]).toMatchObject({ url: 'https://api.ebay.com/buy/browse/v1/item_summary/search?q=watch', auth: 'Bearer v^1' })
  })
  it('refuses everything outside Browse and Taxonomy', () => {
    expect(() => resolveServiceRequest(spec('ebay'), { apiKey: 'a', secret: 'b', path: '/sell/inventory/v1/inventory_item' })).toThrow(/allow-list/)
    expect(() => resolveServiceRequest(spec('ebay'), { apiKey: 'a', secret: 'b', path: '/buy/order/v2/checkout_session/initiate', params: { body: '{}' } })).toThrow()
  })
})

describe('credential refusals', () => {
  it('reads string errors and strips HTML', () => {
    expect(credentialRefusal('Shopify', 401, { errors: '[API] Invalid API key or access token' })).toMatch(/— \[API\] Invalid API key/)
    expect(credentialRefusal('Etsy', 403, { error: 'API key not found or not active' })).toMatch(/— API key not found/)
    expect(credentialRefusal('WooCommerce', 401, { message: '<strong>Error:</strong> Unknown username.' })).toMatch(/— Error: Unknown username\.$/)
  })
})

describe('catalog wiring', () => {
  it('adds the four venues as available services with docs', () => {
    for (const id of ['shopify', 'woocommerce', 'ebay', 'etsy']) {
      expect(PROVIDERS[id], id).toBeDefined()
      const v = getVenue(id)!
      expect(v.status, id).toBe('available')
      expect(v.kind, id).toBe('service')
      expect(v.docs, id).toEqual(['commerce/COMMERCE.md'])
    }
  })
})
