// @vitest-environment node
//
// Unit tests for the Alpha Vantage REST proxy `server/api/connections/alpha-vantage.post.ts`.
//
// Same pattern as the OANDA proxy tests: we install Nitro auto-imports on
// globalThis, stub $fetch, and assert the upstream URL and query parameters.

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
  const mod = await import('~~/server/api/connections/alpha-vantage.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/alpha-vantage', () => {
  it('forwards a TIME_SERIES_DAILY request with apikey in the query string', async () => {
    bodyToReturn = {
      apiKey: '  demo-key  ',
      function: 'TIME_SERIES_DAILY',
      params: { symbol: 'IBM', outputsize: 'compact' }
    }
    fetchMock.mockResolvedValue({ 'Time Series (Daily)': {} })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ 'Time Series (Daily)': {} })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toContain('https://www.alphavantage.co/query?')
    expect(url).toContain('function=TIME_SERIES_DAILY')
    expect(url).toContain('apikey=demo-key')
    expect(url).toContain('symbol=IBM')
    expect(url).toContain('outputsize=compact')
    expect(opts.method).toBe('GET')
  })

  it('uppercases the function parameter', async () => {
    bodyToReturn = {
      apiKey: 'k',
      function: 'global_quote',
      params: { symbol: 'AAPL' }
    }
    fetchMock.mockResolvedValue({ 'Global Quote': {} })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('function=GLOBAL_QUOTE')
  })

  it('strips function/apikey from user-supplied params to prevent duplication', async () => {
    bodyToReturn = {
      apiKey: 'k',
      function: 'SMA',
      params: { symbol: 'IBM', function: 'RSI', apikey: 'evil' }
    }
    fetchMock.mockResolvedValue({})

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    // The function should be SMA (from body.function), not RSI
    expect(url).toContain('function=SMA')
    // apikey should be 'k' (from body.apiKey), not 'evil'
    expect(url).toContain('apikey=k')
    expect(url).not.toContain('apikey=evil')
  })

  it('rejects a missing API key with 400', async () => {
    bodyToReturn = { function: 'GLOBAL_QUOTE', params: { symbol: 'IBM' } }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Alpha Vantage API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a missing function with 400', async () => {
    bodyToReturn = { apiKey: 'k', params: { symbol: 'IBM' } }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing function parameter'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an unsupported function with 400', async () => {
    bodyToReturn = { apiKey: 'k', function: 'DROP_TABLE' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported Alpha Vantage function: DROP_TABLE'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts technical indicator functions', async () => {
    bodyToReturn = {
      apiKey: 'k',
      function: 'RSI',
      params: { symbol: 'IBM', interval: 'daily', time_period: 14, series_type: 'close' }
    }
    fetchMock.mockResolvedValue({ 'Technical Analysis: RSI': {} })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('function=RSI')
    expect(url).toContain('time_period=14')
  })

  it('maps an upstream failure to the error code/message', async () => {
    bodyToReturn = { apiKey: 'k', function: 'GLOBAL_QUOTE', params: { symbol: 'IBM' } }
    fetchMock.mockRejectedValue({ statusCode: 500, message: 'Internal error' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 500,
      statusMessage: 'Internal error'
    })
  })

  it('defaults to 502 when the upstream error has no status', async () => {
    bodyToReturn = { apiKey: 'k', function: 'GLOBAL_QUOTE', params: { symbol: 'IBM' } }
    fetchMock.mockRejectedValue(new Error('network timeout'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'network timeout'
    })
  })
})
