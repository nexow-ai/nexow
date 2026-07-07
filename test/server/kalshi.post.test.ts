// @vitest-environment node
//
// Unit tests for the Kalshi REST proxy `server/api/connections/kalshi.post.ts`.
//
// Like the other connector proxies this is a Nitro h3 handler depending on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`,
// `$fetch`), installed on `globalThis` before the handler is dynamically imported.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { resetProxyCache } from '~~/server/utils/proxyCache'
import { generateKeyPairSync, createVerify, constants } from 'node:crypto'
import { kalshiAuthMessage } from '~~/server/utils/kalshi'

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/kalshi.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
  resetProxyCache()
})

const fakeEvent = () => ({}) as unknown

// A throwaway RSA key for the signed-path test.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string

describe('POST /api/connections/kalshi', () => {
  it('forwards a public (unsigned) market-data GET without auth headers', async () => {
    bodyToReturn = {
      environment: 'live',
      path: '/trade-api/v2/series/KXBTCD/markets/KXBTCD-X/candlesticks',
      query: { period_interval: 60 },
      signed: false
    }
    fetchMock.mockResolvedValueOnce({ candlesticks: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ candlesticks: [] })

    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string> }]
    expect(url).toBe('https://api.elections.kalshi.com/trade-api/v2/series/KXBTCD/markets/KXBTCD-X/candlesticks?period_interval=60')
    expect(opts.method).toBe('GET')
    expect(opts.headers['KALSHI-ACCESS-KEY']).toBeUndefined()
    expect(opts.headers['KALSHI-ACCESS-SIGNATURE']).toBeUndefined()
  })

  it('signs a private call: adds the three headers, targets the demo host, omits the query from the signed path', async () => {
    bodyToReturn = {
      apiKey: ' key-id ',
      secret: pem,
      environment: 'demo',
      method: 'GET',
      path: '/trade-api/v2/portfolio/balance',
      query: { limit: 5 }
    }
    fetchMock.mockResolvedValueOnce({ balance: 1000 })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ balance: 1000 })

    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string> }]
    expect(url).toBe('https://demo-api.kalshi.co/trade-api/v2/portfolio/balance?limit=5')
    expect(opts.headers['KALSHI-ACCESS-KEY']).toBe('key-id')
    const ts = opts.headers['KALSHI-ACCESS-TIMESTAMP']!
    const sig = opts.headers['KALSHI-ACCESS-SIGNATURE']!
    expect(ts).toMatch(/^\d+$/)

    // The signature verifies over `timestamp + GET + path` (NO query string).
    const verifier = createVerify('sha256')
    verifier.update(kalshiAuthMessage(ts, 'GET', '/trade-api/v2/portfolio/balance'))
    verifier.end()
    const ok = verifier.verify(
      { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST },
      sig,
      'base64'
    )
    expect(ok).toBe(true)
  })

  it('rejects a path outside /trade-api/v2 and a traversal attempt', async () => {
    bodyToReturn = { path: '/evil', signed: false }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { path: '/trade-api/v2/../secrets', signed: false }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('rejects a signed call missing credentials', async () => {
    bodyToReturn = { path: '/trade-api/v2/portfolio/balance', method: 'GET' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream error with its status + message', async () => {
    bodyToReturn = { apiKey: 'k', secret: pem, path: '/trade-api/v2/portfolio/balance', method: 'GET' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { error: { message: 'invalid signature' } } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'invalid signature' })
  })
})
