// @vitest-environment node
//
// Unit tests for the Coinbase REST proxy `server/api/connections/coinbase.post.ts`.
// Same harness as the Binance proxy test: install the Nitro auto-imports on
// globalThis, then dynamically import the handler. `$fetch` is a stub whose call
// arguments (URL / method / Bearer header) every test asserts. JWT signing runs
// for real (server/utils/coinbase.ts) over a generated EC key, so we assert the
// shape of the Authorization header rather than an exact, time-dependent token.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { generateKeyPairSync } from 'node:crypto'

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const PEM = privateKey.export({ type: 'sec1', format: 'pem' }) as string
const KEY_NAME = 'organizations/o1/apiKeys/k1'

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
  const mod = await import('~~/server/api/connections/coinbase.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/coinbase', () => {
  it('signs a GET to the brokerage host with a Bearer JWT and forwards the query', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY_NAME}  `,
      apiSecret: PEM,
      path: '/api/v3/brokerage/accounts',
      query: { limit: 250 }
    }
    fetchMock.mockResolvedValue({ accounts: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ accounts: [] })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.coinbase.com/api/v3/brokerage/accounts?limit=250')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    const auth = (opts.headers as Record<string, string>).Authorization
    expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
  })

  it('forwards a POST order with the body and no query string', async () => {
    const order = { client_order_id: 'x', product_id: 'BTC-USD', side: 'BUY', order_configuration: {} }
    bodyToReturn = {
      apiKey: KEY_NAME,
      apiSecret: PEM,
      path: '/api/v3/brokerage/orders',
      method: 'POST',
      body: order
    }
    fetchMock.mockResolvedValue({ success: true })

    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.coinbase.com/api/v3/brokerage/orders')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual(order)
  })

  it('rejects missing credentials and out-of-namespace paths before any upstream call', async () => {
    bodyToReturn = { path: '/api/v3/brokerage/accounts' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Coinbase API key or private key'
    })

    bodyToReturn = { apiKey: KEY_NAME, apiSecret: PEM, path: '/v2/accounts' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Coinbase path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an unparseable private key as a 400', async () => {
    bodyToReturn = { apiKey: KEY_NAME, apiSecret: 'not-a-pem', path: '/api/v3/brokerage/accounts' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Coinbase private key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream Coinbase error to its code/message', async () => {
    bodyToReturn = { apiKey: KEY_NAME, apiSecret: PEM, path: '/api/v3/brokerage/accounts' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Unauthorized'
    })
  })
})
