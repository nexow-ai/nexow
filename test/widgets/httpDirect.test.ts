// @vitest-environment node
//
// When the proxy's shared IP is refused upstream, the host page retries the same public
// GET from the browser — but only where that is as safe as the proxied read.
import { describe, expect, it, vi } from 'vitest'
import { fetchHttpDirect, isPublicHostname, shouldTryDirect } from '~/widgets/bridge/httpDirect'

describe('isPublicHostname', () => {
  it('accepts public names and refuses literals, localhost and internal suffixes', () => {
    expect(isPublicHostname('api.binance.com')).toBe(true)
    for (const h of ['localhost', '127.0.0.1', '192.168.1.10', '[::1]', 'printer.local', 'nas.lan', 'intranet', 'svc.internal']) {
      expect(isPublicHostname(h), h).toBe(false)
    }
  })
})

describe('shouldTryDirect', () => {
  const get = { url: 'https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT' }

  it('retries a GET that upstream refused from the proxy', () => {
    for (const status of [403, 429, 451]) expect(shouldTryDirect(get, { status, data: null, text: '' })).toBe(true)
  })

  it('leaves successes, ordinary errors and server faults alone', () => {
    for (const status of [200, 400, 404, 500, 503]) expect(shouldTryDirect(get, { status, data: null, text: '' })).toBe(false)
  })

  it('never retries a POST, a body, binary reads, plain http or a private host', () => {
    const refused = { status: 403 }
    expect(shouldTryDirect({ ...get, method: 'POST' }, refused)).toBe(false)
    expect(shouldTryDirect({ ...get, body: 'x' }, refused)).toBe(false)
    expect(shouldTryDirect({ ...get, as: 'binary' }, refused)).toBe(false)
    expect(shouldTryDirect({ url: 'http://api.binance.com/x' }, refused)).toBe(false)
    expect(shouldTryDirect({ url: 'https://192.168.0.2/x' }, refused)).toBe(false)
    expect(shouldTryDirect({ url: 'https://user:pw@api.binance.com/x' }, refused)).toBe(false)
    expect(shouldTryDirect({ url: 'not a url' }, refused)).toBe(false)
  })
})

describe('fetchHttpDirect', () => {
  it('reads without credentials or referrer, forwarding only safelisted headers', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"ok":1}', { status: 200 }))
    const result = await fetchHttpDirect(
      { url: 'https://x.test/a', headers: { Accept: 'application/json', Authorization: 'Bearer t', 'X-Tenant': 'a' } },
      fetchImpl as unknown as typeof fetch
    )
    expect(result).toEqual({ status: 200, data: { ok: 1 }, text: '{"ok":1}' })
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(init).toMatchObject({ method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' })
    expect(init.headers).toEqual({ accept: 'application/json' })
  })

  it('keeps text as text, and gives up on a non-2xx or a network/CORS failure', async () => {
    const text = await fetchHttpDirect({ url: 'https://x.test/a', as: 'text' }, (async () => new Response('<feed/>')) as unknown as typeof fetch)
    expect(text).toEqual({ status: 200, data: null, text: '<feed/>' })
    expect(await fetchHttpDirect({ url: 'https://x.test/a' }, (async () => new Response('', { status: 403 })) as unknown as typeof fetch)).toBeNull()
    expect(await fetchHttpDirect({ url: 'https://x.test/a' }, (async () => { throw new TypeError('Failed to fetch') }) as unknown as typeof fetch)).toBeNull()
  })
})
