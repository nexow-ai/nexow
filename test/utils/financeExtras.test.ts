// @vitest-environment node
//
// Looker, Revolut Business, Bloomberg Data License, Morningstar, Fidelity (through
// Plaid) and TradingView: hosts, how each credential becomes an Authorization
// (form login, refresh-token grant with an RS256 assertion, per-request HS256 JWT,
// Basic token exchange), the read-only allow-lists, the auth-check path, the Plaid
// holdings mapping and the TradingView embed URL. Plus the JWT helpers themselves.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { generateKeyPairSync, verify as nodeVerify, createHmac } from 'node:crypto'
import {
  SERVICE_AUTH_CHECK_PATH,
  SERVICE_REST,
  bloombergJwtHeaders,
  handleServiceRest,
  resolveServiceRequest
} from '~~/server/utils/serviceRest'
import { hexBytes, hs256Jwt, pkcs1ToPkcs8, rs256Jwt, rsaPemToPkcs8 } from '~~/server/utils/jwtSign'
import {
  FIDELITY_PLAID_INSTITUTION,
  TRADINGVIEW_EMBED_BASE,
  fidelity,
  mapPlaidHoldings,
  plaidInvestmentSummary,
  tradingViewWidgetUrl,
  tradingview
} from '~/connections/providers/financeExtras'
import { serviceRestBody } from '~/connections/providers/lib/serviceRest'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))

afterEach(() => vi.unstubAllGlobals())

describe('JWT helpers', () => {
  it('signs HS256 exactly like an independent HMAC', async () => {
    const key = hexBytes('00112233445566778899aabbccddeeff')
    const jwt = await hs256Jwt({ a: 1 }, key)
    const [h, p, s] = jwt.split('.')
    expect(decode(h!)).toEqual({ alg: 'HS256', typ: 'JWT' })
    expect(decode(p!)).toEqual({ a: 1 })
    expect(s).toBe(createHmac('sha256', Buffer.from(key)).update(`${h}.${p}`).digest('base64url'))
    expect(() => hexBytes('xyz')).toThrow()
  })

  it('signs RS256 with a PKCS#8 or a PKCS#1 PEM, verifiable with the public key', async () => {
    const { privateKey, publicKey: pub } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    for (const type of ['pkcs8', 'pkcs1'] as const) {
      const pem = privateKey.export({ type, format: 'pem' }) as string
      const jwt = await rs256Jwt({ sub: 'c' }, pem)
      const [h, p, s] = jwt.split('.')
      expect(decode(h!).alg).toBe('RS256')
      expect(nodeVerify('sha256', Buffer.from(`${h}.${p}`), pub, Buffer.from(s!, 'base64url')), type).toBe(true)
    }
    // The PKCS#1 → PKCS#8 wrap is byte-identical to what OpenSSL exports.
    const p1 = privateKey.export({ type: 'pkcs1', format: 'der' }) as Buffer
    const p8 = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer
    expect(Buffer.from(pkcs1ToPkcs8(p1)).equals(p8)).toBe(true)
    expect(() => rsaPemToPkcs8('not a key')).toThrow()
  })
})

describe('Looker', () => {
  it('needs a Looker host and logs in with the id/secret in the form body', () => {
    const r = resolveServiceRequest(spec('looker'), { baseUrl: 'https://acme.cloud.looker.com', apiKey: 'cid', secret: 'sec', path: '/api/4.0/user' })
    expect(r.url).toBe('https://acme.cloud.looker.com/api/4.0/user')
    expect(r.tokenExchange).toMatchObject({ url: 'https://acme.cloud.looker.com/api/4.0/login', clientAuth: 'form', scheme: 'token' })
    expect(() => resolveServiceRequest(spec('looker'), { baseUrl: 'https://evil.example', apiKey: 'c', secret: 's', path: '/api/4.0/user' })).toThrow(/\.looker\.com/)
  })

  it('allows an inline query run, nothing else that posts', () => {
    const s = spec('looker')
    const q = { model: 'm', view: 'v', fields: ['v.a'], limit: '10' }
    expect(resolveServiceRequest(s, { baseUrl: 'https://a.looker.app', apiKey: 'c', secret: 's', path: '/api/4.0/queries/run/json', params: { body: JSON.stringify(q) } }).method).toBe('POST')
    expect(() =>
      resolveServiceRequest(s, { baseUrl: 'https://a.looker.app', apiKey: 'c', secret: 's', path: '/api/4.0/queries/run/json', params: { body: JSON.stringify({ ...q, id: 1, client_id: 'x' }) } })
    ).toThrow(/not allowed/)
    expect(() => resolveServiceRequest(s, { baseUrl: 'https://a.looker.app', apiKey: 'c', secret: 's', path: '/api/4.0/users', params: { body: '{}' } })).toThrow(/takes no body/)
  })

  it('sends `token <t>` after a form-body login', async () => {
    const calls: { url: string; headers: Record<string, string>; body?: unknown }[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts: { headers: Record<string, string>; body?: unknown }) => {
        calls.push({ url, headers: opts.headers, body: opts.body })
        if (url.endsWith('/api/4.0/login')) return { access_token: 'LK1', expires_in: 3600 }
        return { id: 7 }
      })
    )
    await handleServiceRest('looker', { baseUrl: 'https://form.cloud.looker.com', apiKey: 'cid-form', secret: 'sec-form', path: '/api/4.0/user' })
    expect(calls[0]!.headers.Authorization).toBeUndefined()
    expect(new URLSearchParams(String(calls[0]!.body)).get('client_secret')).toBe('sec-form')
    expect(calls[1]!.headers.Authorization).toBe('token LK1')
  })
})

describe('Revolut Business', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string
  const base = { apiKey: 'cid', secret: pem, refreshToken: 'oa_sand_abcdefghijkl', issuer: 'https://example.com/callback', region: 'sandbox' }

  it('reads accounts and transactions only', () => {
    const r = resolveServiceRequest(spec('revolut'), { ...base, path: '/api/1.0/accounts' })
    expect(r.url).toBe('https://sandbox-b2b.revolut.com/api/1.0/accounts')
    expect(r.tokenExchange).toMatchObject({ url: 'https://sandbox-b2b.revolut.com/api/1.0/auth/token', clientAuth: 'revolut', issuer: 'example.com' })
    for (const path of ['/api/1.0/pay', '/api/1.0/transfer', '/api/1.0/exchange', '/api/1.0/auth/token']) {
      expect(() => resolveServiceRequest(spec('revolut'), { ...base, path }), path).toThrow(/allow-list/)
    }
    expect(() => resolveServiceRequest(spec('revolut'), { ...base, refreshToken: '', path: '/api/1.0/accounts' })).toThrow(/refresh token/)
    expect(() => resolveServiceRequest(spec('revolut'), { ...base, issuer: 'nodot', path: '/api/1.0/accounts' })).toThrow(/issuer/)
  })

  it('refreshes with a client assertion signed for the issuer', async () => {
    let form: URLSearchParams | null = null
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts: { headers: Record<string, string>; body?: unknown }) => {
        if (url.endsWith('/auth/token')) {
          form = new URLSearchParams(String(opts.body))
          expect(opts.headers.Authorization).toBeUndefined()
          return { access_token: 'oa_sand_access', expires_in: 2399 }
        }
        expect(opts.headers.Authorization).toBe('Bearer oa_sand_access')
        return []
      })
    )
    await handleServiceRest('revolut', { ...base, apiKey: 'cid-rev', path: '/api/1.0/accounts' })
    expect(form!.get('grant_type')).toBe('refresh_token')
    expect(form!.get('refresh_token')).toBe('oa_sand_abcdefghijkl')
    expect(form!.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    const claims = decode(form!.get('client_assertion')!.split('.')[1]!)
    expect(claims).toMatchObject({ iss: 'example.com', sub: 'cid-rev', aud: 'https://revolut.com' })
  })

  it('carries the refresh token and issuer from the connection', () => {
    expect(serviceRestBody('cid', { refreshToken: ' r ', issuer: 'example.com' }, '/x')).toMatchObject({ refreshToken: 'r', issuer: 'example.com' })
  })
})

describe('Bloomberg Data License', () => {
  it('signs every call with a JWT over method, host and path', async () => {
    const h = await bloombergJwtHeaders({ method: 'get', url: 'https://api.bloomberg.com/eap/catalogs/?x=1', apiKey: 'cid', secret: '0a0b' })
    expect(h['api-version']).toBe('2')
    const claims = decode(h.JWT!.split('.')[1]!)
    expect(claims).toMatchObject({ iss: 'cid', client_id: 'cid', method: 'GET', host: 'api.bloomberg.com', path: '/eap/catalogs/', region: 'default' })
    expect(claims.exp - claims.iat).toBe(50)
    await expect(bloombergJwtHeaders({ method: 'GET', url: 'https://api.bloomberg.com/eap/', apiKey: 'c', secret: 'not-hex' })).rejects.toThrow(/hex/)
  })

  it('only GETs under /eap/', () => {
    expect(resolveServiceRequest(spec('bloomberg'), { apiKey: 'c', secret: '00', path: '/eap/catalogs/' }).url).toBe('https://api.bloomberg.com/eap/catalogs/')
    expect(() => resolveServiceRequest(spec('bloomberg'), { apiKey: 'c', secret: '00', path: '/eap/catalogs/1/requests/', params: { body: '{}' } })).toThrow(/takes no body/)
    expect(() => resolveServiceRequest(spec('bloomberg'), { apiKey: 'c', secret: '00', path: '/other' })).toThrow(/allow-list/)
  })
})

describe('Morningstar and the auth-check path', () => {
  it('answers ok once the token exchange succeeds, without another call', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return { access_token: 'MS', expires_in: 3600 }
      })
    )
    await expect(handleServiceRest('morningstar', { apiKey: 'user-ac', secret: 'pw', path: SERVICE_AUTH_CHECK_PATH })).resolves.toEqual({ ok: true })
    expect(urls).toEqual(['https://www.us-api.morningstar.com/token/oauth'])
  })

  it('is only an auth check for token-exchange services', () => {
    expect(() => resolveServiceRequest(spec('stripe'), { apiKey: 'k', path: SERVICE_AUTH_CHECK_PATH })).toThrow(/allow-list/)
  })
})

describe('Fidelity through Plaid', () => {
  const res = {
    accounts: [{ account_id: 'a1', type: 'investment', balances: { current: 1500, iso_currency_code: 'USD' } }],
    holdings: [
      { account_id: 'a1', security_id: 's1', quantity: 10, institution_price: 100, institution_value: 1000, cost_basis: 800 },
      { account_id: 'a1', security_id: 's2', quantity: 2, institution_price: 200, institution_value: 400, cost_basis: null },
      { account_id: 'a1', security_id: 'cash', quantity: 100, institution_price: 1, institution_value: 100 }
    ],
    securities: [
      { security_id: 's1', ticker_symbol: 'FXAIX', type: 'mutual fund' },
      { security_id: 's2', ticker_symbol: null, name: 'Some Bond', type: 'fixed income' },
      { security_id: 'cash', ticker_symbol: 'CUR:USD', type: 'cash' }
    ]
  }

  it('maps holdings with cost basis per unit and leaves cash to the summary', () => {
    const pos = mapPlaidHoldings(res, 'fidelity')
    expect(pos.map((p) => p.symbol)).toEqual(['FXAIX', 'Some Bond'])
    expect(pos[0]).toMatchObject({ units: 10, averagePrice: 80, unrealizedPL: 200, marginUsed: 1000 })
    expect(pos[1]).toMatchObject({ averagePrice: 200, unrealizedPL: 0 })
    expect(plaidInvestmentSummary(res, 'fidelity', pos)).toMatchObject({ nav: 1500, balance: 100, unrealizedPL: 200, openPositionCount: 2 })
  })

  it('refuses an Item linked to another institution', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => ({ item: { institution_id: 'ins_3', institution_name: 'Chase' } })))
    await expect(fidelity.validate!({ apiKey: 'c', meta: { secret: 's', accessToken: 'access-sandbox-1' } })).rejects.toThrow(/Chase, not Fidelity/)
    vi.stubGlobal('$fetch', vi.fn(async () => ({ item: { institution_id: FIDELITY_PLAID_INSTITUTION } })))
    await expect(fidelity.validate!({ apiKey: 'c', meta: { secret: 's', accessToken: 'access-sandbox-1' } })).resolves.toEqual({})
    await expect(fidelity.validate!({ apiKey: 'c', meta: { secret: 's' } })).rejects.toThrow(/access token/)
  })
})

describe('TradingView widgets', () => {
  it('builds the iframe URL the official embed script builds', () => {
    const url = tradingViewWidgetUrl('ticker-tape', { symbols: [{ proName: 'BITSTAMP:BTCUSD' }] })
    expect(url.startsWith(`${TRADINGVIEW_EMBED_BASE}ticker-tape/?locale=en#`)).toBe(true)
    expect(JSON.parse(decodeURIComponent(url.split('#')[1]!))).toEqual({ symbols: [{ proName: 'BITSTAMP:BTCUSD' }] })
    expect(tradingview.requiresKey).toBe(false)
    expect(tradingview.description).toContain('ctx.embed.web')
  })
})

describe('catalog wiring', () => {
  it('makes the six venues available, documented and BETA', () => {
    for (const id of ['looker', 'revolut', 'bloomberg', 'morningstar', 'fidelity', 'tradingview']) {
      expect(PROVIDERS[id], id).toBeDefined()
      const v = getVenue(id)!
      expect(v.status, id).toBe('available')
      expect(v.beta, id).toBe(true)
      expect(v.docs, id).toEqual(['finance_extras/FINANCE_EXTRAS.md'])
      expect(v.trading ?? false, id).toBe(false)
    }
    expect(getVenue('revolut')!.auth!.fields.map((f) => f.key)).toEqual(['region', 'apiKey', 'secret', 'refreshToken', 'issuer'])
    expect(getVenue('fidelity')!.auth!.fields.map((f) => f.key)).toEqual(['region', 'apiKey', 'secret', 'accessToken'])
    expect(getVenue('tradingview')!.auth!.fields).toEqual([])
  })
})
