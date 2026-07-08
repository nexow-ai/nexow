// @vitest-environment node
//
// Tests for the Rithmic proxy `server/api/connections/rithmic.post.ts` and the pure
// credential/gateway helpers in `server/utils/rithmic.ts`. The protobuf WebSocket
// client itself can't run in CI (no live gateway), so `runRithmic` is mocked and we
// assert the proxy's dispatch + error mapping; the wire codec is covered separately
// in rithmicProto.test.ts.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { normalizeGateway, deriveEnvironment, normalizeCreds } from '~~/server/utils/rithmic'

const { runRithmicMock } = vi.hoisted(() => ({ runRithmicMock: vi.fn() }))
vi.mock('~~/server/utils/rithmic', async (importActual) => {
  const actual = await importActual<typeof import('~~/server/utils/rithmic')>()
  return { ...actual, runRithmic: runRithmicMock }
})

describe('normalizeGateway', () => {
  it('accepts a wss URL under rithmic.com and normalizes to host:port', () => {
    expect(normalizeGateway('wss://rituz00100.rithmic.com:443')).toBe('wss://rituz00100.rithmic.com:443')
    expect(normalizeGateway('wss://rprotocol.rithmic.com')).toBe('wss://rprotocol.rithmic.com:443')
  })
  it('rejects non-wss, non-rithmic hosts and empty input', () => {
    expect(() => normalizeGateway('https://rituz00100.rithmic.com')).toThrow(/wss/)
    expect(() => normalizeGateway('wss://evil.example.com')).toThrow(/rithmic\.com/)
    expect(() => normalizeGateway('')).toThrow(/required/)
  })
})

describe('deriveEnvironment', () => {
  it('treats test/paper systems as practice, everything else live', () => {
    expect(deriveEnvironment('Rithmic Test')).toBe('practice')
    expect(deriveEnvironment('Rithmic Paper Trading')).toBe('practice')
    expect(deriveEnvironment('Apex')).toBe('live')
    expect(deriveEnvironment('Rithmic 01')).toBe('live')
  })
})

describe('normalizeCreds', () => {
  const ok = {
    gateway: 'wss://rituz00100.rithmic.com:443',
    system: 'Rithmic Test',
    user: 'me',
    password: 'pw',
    appName: 'MyApp'
  }
  it('validates and defaults appVersion', () => {
    expect(normalizeCreds({ ...ok })).toEqual({
      gateway: 'wss://rituz00100.rithmic.com:443',
      system: 'Rithmic Test',
      user: 'me',
      password: 'pw',
      appName: 'MyApp',
      appVersion: '1.0.0.0'
    })
  })
  it('requires system, user/password and appName', () => {
    expect(() => normalizeCreds({ ...ok, system: '' })).toThrow(/system/i)
    expect(() => normalizeCreds({ ...ok, password: '' })).toThrow(/username and password/i)
    expect(() => normalizeCreds({ ...ok, appName: '' })).toThrow(/app name/i)
  })
})

describe('POST /api/connections/rithmic', () => {
  let bodyToReturn: unknown
  let handler: (event: unknown) => Promise<unknown>

  beforeAll(async () => {
    const g = globalThis as Record<string, unknown>
    g.defineEventHandler = defineEventHandler
    g.createError = createError
    g.readBody = vi.fn(async () => bodyToReturn)
    handler = (await import('~~/server/api/connections/rithmic.post')).default as typeof handler
  })

  beforeEach(() => {
    runRithmicMock.mockReset()
    bodyToReturn = undefined
  })

  const fakeEvent = () => ({}) as unknown

  it('rejects an unknown op before touching the client', async () => {
    bodyToReturn = { op: 'nope' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(runRithmicMock).not.toHaveBeenCalled()
  })

  it('dispatches a known op and returns the client result', async () => {
    bodyToReturn = { op: 'history', gateway: 'wss://x.rithmic.com:443' }
    runRithmicMock.mockResolvedValue({ bars: [{ time: 1, open: 1, high: 1, low: 1, close: 1 }] })
    const res = await handler(fakeEvent())
    expect(res).toEqual({ bars: [{ time: 1, open: 1, high: 1, low: 1, close: 1 }] })
    expect(runRithmicMock).toHaveBeenCalledWith(bodyToReturn)
  })

  it('maps an input error to 400 and an upstream failure to 502', async () => {
    bodyToReturn = { op: 'history' }
    runRithmicMock.mockRejectedValueOnce(new Error('A Rithmic gateway URL is required'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })

    runRithmicMock.mockRejectedValueOnce(new Error('Could not reach the Rithmic gateway'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 502 })
  })
})
