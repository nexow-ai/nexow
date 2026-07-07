// @vitest-environment node
//
// Unit tests for the FXCM REST proxy `server/api/connections/fxcm.post.ts`.
// Same harness as the OANDA/Binance proxy tests: install the Nitro auto-imports on
// globalThis, then dynamically import the handler. `$fetch` is a stub. FXCM needs
// TWO upstream calls per request — the socket.io handshake (returns text with the
// sid) then the REST call — so the stub routes on the URL and every test asserts
// the bearer header (`<socket_id><token>`), method, URL and body it produced.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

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
  const mod = await import('~~/server/api/connections/fxcm.post')
  handler = mod.default as unknown as Handler
})

// Default: the first call (handshake) yields a sid; the caller overrides the
// second (REST) call's resolved value as needed.
function mockHandshakeThen(restValue: unknown) {
  fetchMock.mockImplementation((url: string) => {
    if (String(url).includes('/socket.io/')) {
      return Promise.resolve('96:0{"sid":"SID42","upgrades":["websocket"],"pingInterval":25000}')
    }
    return Promise.resolve(restValue)
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/fxcm', () => {
  it('handshakes for a sid then forwards a GET candle read with the bearer header', async () => {
    bodyToReturn = {
      apiKey: '  tok-123  ',
      environment: 'practice',
      path: '/candles/1/H1',
      params: { num: 10 }
    }
    mockHandshakeThen({ candles: [[1, 2, 3]] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ candles: [[1, 2, 3]] })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [hsUrl, hsOpts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(hsUrl).toMatch(/^https:\/\/api-demo\.fxcm\.com\/socket\.io\/\?EIO=3&transport=polling&access_token=tok-123/)
    expect(hsOpts.responseType).toBe('text')

    const [url, opts] = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    expect(url).toBe('https://api-demo.fxcm.com/candles/1/H1?num=10')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    // Bearer is socket_id + token (trimmed), concatenated with no separator.
    expect((opts.headers as Record<string, string>).Authorization).toBe('Bearer SID42tok-123')
  })

  it('routes to the live host and form-encodes the body for a POST order', async () => {
    bodyToReturn = {
      apiKey: 'tok-live',
      environment: 'live',
      path: '/trading/open_trade',
      method: 'post',
      params: { account_id: '1027808', symbol: 'EUR/USD', is_buy: 'true', amount: 10 }
    }
    mockHandshakeThen({ response: { executed: true }, data: { orderId: 9 } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ response: { executed: true }, data: { orderId: 9 } })

    const [hsUrl] = fetchMock.mock.calls[0] as [string]
    expect(hsUrl).toMatch(/^https:\/\/api\.fxcm\.com\/socket\.io\//)

    const [url, opts] = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    // POST keeps params in the form body, not the URL.
    expect(url).toBe('https://api.fxcm.com/trading/open_trade')
    expect(opts.method).toBe('POST')
    expect((opts.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(opts.body).toBe('account_id=1027808&symbol=EUR%2FUSD&is_buy=true&amount=10')
  })

  it('repeats array params (e.g. models=Account&models=OpenPosition)', async () => {
    bodyToReturn = {
      apiKey: 'tok',
      path: '/trading/get_model',
      params: { models: ['Account', 'OpenPosition'] }
    }
    mockHandshakeThen({ response: { executed: true }, accounts: [] })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[1] as [string]
    expect(url).toBe('https://api-demo.fxcm.com/trading/get_model?models=Account&models=OpenPosition')
  })

  it('rejects a missing token, bad method and an out-of-scope path before any upstream call', async () => {
    bodyToReturn = { path: '/candles/1/H1' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing FXCM access token'
    })

    bodyToReturn = { apiKey: 't', path: '/candles/1/H1', method: 'DELETE' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    bodyToReturn = { apiKey: 't', path: '/trading/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid FXCM path'
    })

    bodyToReturn = { apiKey: 't', path: '/account' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid FXCM path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails with 401 when the handshake reply carries no sid', async () => {
    bodyToReturn = { apiKey: 'bad', path: '/candles/1/H1', params: { num: 1 } }
    fetchMock.mockResolvedValue('96:0{"upgrades":[]}')
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'FXCM rejected the access token'
    })
    // Only the handshake ran; the REST call is never attempted.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps an upstream failure to the error code/message it carries', async () => {
    bodyToReturn = { apiKey: 't', path: '/candles/1/H1', params: { num: 1 } }
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/socket.io/')) return Promise.resolve('96:0{"sid":"S"}')
      return Promise.reject({ statusCode: 403, data: { response: { error: 'Token expired' } } })
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: 'Token expired'
    })
  })
})
