// @vitest-environment node
//
// Contract tests for the prop-firm platform proxies:
//   server/api/connections/{topstepx,metaapi,tradelocker,match-trader,dxtrade,ctrader}.post.ts
//
// Same harness and invariants as connectionProxies2: `$fetch` is a stub whose
// calls are asserted, Nitro auto-imports are installed on globalThis, and each
// route must (1) talk only to its fixed or SSRF-validated host, (2) refuse bad
// input before any network call, (3) keep credentials and minted tokens out of
// responses and errors, (4) mint per credential set (no cache bleed between
// tenants) and (5) retry an expired session at most once. cTrader's socket is
// exercised against a scripted fake WebSocket that answers by payloadType.

import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { resetTopstepxTokenCache } from '~~/server/utils/topstepx'
import { resetTradelockerSessionCache } from '~~/server/utils/tradelocker'
import { resetMatchTraderSessionCache } from '~~/server/utils/matchTrader'
import { resetDxtradeSessionCache } from '~~/server/utils/dxtrade'
import { ctraderSnapshot, PT } from '~~/server/utils/ctrader'

let bodyToReturn: unknown
const fetchMock = vi.fn()
const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>
const routes: Record<string, Handler> = {}

beforeAll(async () => {
  for (const name of ['topstepx', 'metaapi', 'tradelocker', 'match-trader', 'dxtrade', 'ctrader']) {
    routes[name] = (await import(`~~/server/api/connections/${name}.post.ts`)).default as unknown as Handler
  }
})

beforeEach(() => {
  fetchMock.mockReset()
  warnSpy.mockClear()
  bodyToReturn = undefined
  resetTopstepxTokenCache()
  resetTradelockerSessionCache()
  resetMatchTraderSessionCache()
  resetDxtradeSessionCache()
})

const ev = () => ({}) as unknown
const callArgs = (i: number) => fetchMock.mock.calls[i] as [string, Record<string, unknown>]
const headersOf = (opts: Record<string, unknown>) => opts.headers as Record<string, string>

function dumpError(err: unknown): string {
  const e = (err ?? {}) as Error & { statusMessage?: string; data?: unknown; cause?: unknown }
  return [e.message, e.statusMessage, e.stack, JSON.stringify(e), JSON.stringify(e.data ?? null)].join('\n')
}

async function rejection(run: () => Promise<unknown>): Promise<Error & { statusCode?: number; statusMessage?: string }> {
  try {
    await run()
  } catch (err) {
    return err as Error & { statusCode?: number; statusMessage?: string }
  }
  throw new Error('expected a rejection')
}

function httpError(status: number): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status, statusCode: status })
}

// ---------------------------------------------------------------------------
describe('POST /api/connections/topstepx', () => {
  const CREDS = { apiKey: ' jane.trader ', secret: 'k7Qm-secret' }

  it('logs in with the API key, then bearer-POSTs the allow-listed read', async () => {
    bodyToReturn = { ...CREDS, path: '/api/Account/search', body: { onlyActiveAccounts: true } }
    fetchMock.mockResolvedValueOnce({ token: 'px-token', success: true, errorCode: 0 })
    fetchMock.mockResolvedValueOnce({ accounts: [{ id: 1, name: 'A', balance: 50000 }], success: true, errorCode: 0 })

    const res = (await routes.topstepx!(ev())) as { accounts: unknown[] }
    expect(res.accounts).toHaveLength(1)
    const [loginUrl, loginOpts] = callArgs(0)
    expect(loginUrl).toBe('https://api.topstepx.com/api/Auth/loginKey')
    expect(loginOpts.body).toEqual({ userName: 'jane.trader', apiKey: 'k7Qm-secret' })
    const [url, opts] = callArgs(1)
    expect(url).toBe('https://api.topstepx.com/api/Account/search')
    expect(opts.method).toBe('POST')
    expect(headersOf(opts).Authorization).toBe('Bearer px-token')
    expect(opts.body).toEqual({ onlyActiveAccounts: true })
    expect(JSON.stringify(res)).not.toContain('px-token')
  })

  it('turns a HTTP-200 login failure into a legible auth error without the key', async () => {
    bodyToReturn = { ...CREDS, path: '/api/Account/search' }
    fetchMock.mockResolvedValueOnce({ token: null, success: false, errorCode: 9, errorMessage: null })
    const err = await rejection(() => routes.topstepx!(ev()))
    expect(err.statusCode).toBe(403)
    expect(err.statusMessage).toMatch(/API subscription/)
    expect(dumpError(err)).not.toContain('k7Qm-secret')
  })

  it('surfaces a success:false data envelope as an error, not a 200', async () => {
    bodyToReturn = { ...CREDS, path: '/api/Position/searchOpen', body: { accountId: 9 } }
    fetchMock.mockResolvedValueOnce({ token: 't', success: true })
    fetchMock.mockResolvedValueOnce({ success: false, errorCode: 1, errorMessage: 'Account not found' })
    const err = await rejection(() => routes.topstepx!(ev()))
    expect(err.statusMessage).toBe('Account not found')
  })

  it('refuses order placement and unknown paths before any network call', async () => {
    for (const path of ['/api/Order/place', '/api/Auth/loginKey', '/api/Position/closeContract', 'https://evil.test/x']) {
      bodyToReturn = { ...CREDS, path }
      const err = await rejection(() => routes.topstepx!(ev()))
      expect(err.statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('re-logs in once on a 401 and gives up on a second', async () => {
    bodyToReturn = { ...CREDS, path: '/api/Account/search' }
    fetchMock.mockResolvedValueOnce({ token: 't1', success: true })
    fetchMock.mockRejectedValueOnce(httpError(401))
    fetchMock.mockResolvedValueOnce({ token: 't2', success: true })
    fetchMock.mockRejectedValueOnce(httpError(401))
    const err = await rejection(() => routes.topstepx!(ev()))
    expect(err.statusCode).toBe(401)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('mints separately for two different users (no cache bleed)', async () => {
    fetchMock.mockImplementation(async (url: string, opts: Record<string, unknown>) =>
      url.endsWith('/loginKey')
        ? { token: `tok-${(opts.body as { userName: string }).userName}`, success: true }
        : { accounts: [], success: true }
    )
    bodyToReturn = { apiKey: 'alice', secret: 'a', path: '/api/Account/search' }
    await routes.topstepx!(ev())
    bodyToReturn = { apiKey: 'bob', secret: 'b', path: '/api/Account/search' }
    await routes.topstepx!(ev())
    const bearers = fetchMock.mock.calls.filter(([u]) => !String(u).endsWith('/loginKey')).map(([, o]) => headersOf(o).Authorization)
    expect(bearers).toEqual(['Bearer tok-alice', 'Bearer tok-bob'])
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/metaapi', () => {
  it('lists accounts on the provisioning host with the auth-token header', async () => {
    bodyToReturn = { apiKey: 'ma-token', op: 'accounts' }
    fetchMock.mockResolvedValueOnce([])
    await routes.metaapi!(ev())
    const [url, opts] = callArgs(0)
    expect(url).toBe('https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts')
    expect(headersOf(opts)['auth-token']).toBe('ma-token')
  })

  it('reads account information on the account region host', async () => {
    bodyToReturn = { apiKey: 'ma-token', op: 'account-information', region: 'london', accountId: '865d3a4d-3803' }
    fetchMock.mockResolvedValueOnce({ balance: 1 })
    await routes.metaapi!(ev())
    expect(callArgs(0)[0]).toBe('https://mt-client-api-v1.london.agiliumtrade.ai/users/current/accounts/865d3a4d-3803/account-information')
  })

  it('refuses a region or account id that could repoint the host', async () => {
    for (const ref of [
      { region: 'evil.test/x', accountId: 'a' },
      { region: 'london', accountId: '../../trade' },
      { region: 'london.evil', accountId: 'a' },
      { region: 'london', accountId: 'a/trade' }
    ]) {
      bodyToReturn = { apiKey: 't', op: 'positions', ...ref }
      expect((await rejection(() => routes.metaapi!(ev()))).statusCode).toBe(400)
    }
    bodyToReturn = { apiKey: 't', op: 'trade' }
    expect((await rejection(() => routes.metaapi!(ev()))).statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/tradelocker', () => {
  const CREDS = { apiKey: 'me@x.com', password: ' pw ', server: 'FIRM-LIVE', environment: 'live' }

  it('logs in on the live host and snapshots with accNum + zipped columns', async () => {
    bodyToReturn = { ...CREDS, op: 'snapshot', accountId: '777' }
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/jwt/token')) return { accessToken: 'tl-jwt', refreshToken: 'r', expireDate: 'x' }
      if (url.endsWith('/auth/jwt/all-accounts')) return { accounts: [{ id: '777', name: 'Eval', currency: 'USD', accNum: '2' }] }
      if (url.endsWith('/trade/config'))
        return {
          d: {
            accountDetailsConfig: { columns: [{ id: 'balance' }, { id: 'projectedBalance' }] },
            positionsConfig: { columns: [{ id: 'id' }, { id: 'tradableInstrumentId' }, { id: 'side' }, { id: 'qty' }] }
          }
        }
      if (url.endsWith('/state')) return { d: { accountDetailsData: [10000, 9950] } }
      if (url.endsWith('/positions')) return { d: { positions: [['p1', '55', 'buy', '1']] } }
      if (url.endsWith('/instruments')) return { d: { instruments: [{ tradableInstrumentId: 55, name: 'XAUUSD' }] } }
      throw new Error(`unexpected ${url}`)
    })
    const res = (await routes.tradelocker!(ev())) as { state: Record<string, unknown>; positions: Record<string, unknown>[] }
    expect(res.state).toEqual({ balance: 10000, projectedBalance: 9950 })
    expect(res.positions[0]).toMatchObject({ id: 'p1', side: 'buy', qty: '1', symbol: 'XAUUSD' })
    const [loginUrl, loginOpts] = callArgs(0)
    expect(loginUrl).toBe('https://live.tradelocker.com/backend-api/auth/jwt/token')
    expect(loginOpts.body).toEqual({ email: 'me@x.com', password: ' pw ', server: 'FIRM-LIVE' }) // password byte-exact
    const stateCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/trade/accounts/777/state'))!
    expect(headersOf(stateCall[1]).accNum).toBe('2')
    expect(headersOf(stateCall[1]).Authorization).toBe('Bearer tl-jwt')
    expect(JSON.stringify(res)).not.toContain('tl-jwt')
  })

  it('refuses missing credentials, bad ops and odd account ids before the network', async () => {
    for (const body of [
      { apiKey: 'a', password: 'p', op: 'accounts' },
      { ...CREDS, op: 'orders' },
      { ...CREDS, op: 'snapshot', accountId: '../1' }
    ]) {
      bodyToReturn = body
      expect((await rejection(() => routes.tradelocker!(ev()))).statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/match-trader', () => {
  const CREDS = { apiKey: 'me@x.com', password: 'pw', platformUrl: 'mtr.example-firm.com' }
  const LOGIN = {
    email: 'me@x.com',
    token: 'co-auth-jwt',
    tradingAccounts: [
      { tradingAccountId: 'A1', tradingApiToken: 'tat-1', offer: { name: 'Phase 1', currency: 'USD', system: { uuid: 'sys-uuid-1' } } }
    ]
  }

  it('discovers the broker id, logs in and lists accounts without tokens', async () => {
    bodyToReturn = { ...CREDS, op: 'accounts' }
    fetchMock.mockResolvedValueOnce({ partnerId: '42', brokerName: 'Firm' })
    fetchMock.mockResolvedValueOnce(LOGIN)
    const res = await routes['match-trader']!(ev())
    expect(res).toEqual([{ tradingAccountId: 'A1', name: 'Phase 1', currency: 'USD', demo: undefined }])
    expect(callArgs(0)[0]).toBe('https://mtr.example-firm.com/manager/platform-details')
    const [loginUrl, loginOpts] = callArgs(1)
    expect(loginUrl).toBe('https://mtr.example-firm.com/manager/mtr-login')
    expect(loginOpts.body).toEqual({ email: 'me@x.com', password: 'pw', brokerId: '42' })
    expect(loginOpts.redirect).toBe('error')
    expect(JSON.stringify(res)).not.toMatch(/co-auth-jwt|tat-1/)
  })

  it('reads balance + open positions with Auth-trading-api and the co-auth cookie', async () => {
    bodyToReturn = { ...CREDS, brokerId: '42', op: 'snapshot', accountId: 'A1' }
    fetchMock.mockResolvedValueOnce(LOGIN)
    fetchMock.mockResolvedValueOnce({ balance: '1010.00', equity: '1010.00' })
    fetchMock.mockResolvedValueOnce({ positions: [{ id: 'W1', symbol: 'EURUSD' }] })
    const res = (await routes['match-trader']!(ev())) as { positions: unknown[] }
    expect(res.positions).toHaveLength(1)
    const [balUrl, balOpts] = callArgs(1)
    expect(balUrl).toBe('https://mtr.example-firm.com/mtr-api/sys-uuid-1/balance')
    expect(headersOf(balOpts)['Auth-trading-api']).toBe('tat-1')
    expect(headersOf(balOpts).Cookie).toBe('co-auth=co-auth-jwt')
    expect(callArgs(2)[0]).toBe('https://mtr.example-firm.com/mtr-api/sys-uuid-1/open-positions')
  })

  it('refuses private, loopback, metadata and non-https platform URLs before the network', async () => {
    for (const platformUrl of [
      'http://mtr.example-firm.com',
      'https://127.0.0.1',
      'https://localhost',
      'https://169.254.169.254',
      'https://10.0.0.5',
      'https://user:pw@mtr.example-firm.com'
    ]) {
      bodyToReturn = { ...CREDS, platformUrl, op: 'accounts' }
      const err = await rejection(() => routes['match-trader']!(ev()))
      expect(err.statusCode, platformUrl).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not let a tradingApiDomain repoint the proxy to a private host', async () => {
    bodyToReturn = { ...CREDS, brokerId: '42', op: 'snapshot', accountId: 'A1' }
    const evil = structuredClone(LOGIN)
    ;(evil.tradingAccounts[0]!.offer.system as Record<string, unknown>).tradingApiDomain = '127.0.0.1'
    fetchMock.mockResolvedValueOnce(evil)
    const err = await rejection(() => routes['match-trader']!(ev()))
    expect(err.statusCode).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(1) // only the login
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/dxtrade', () => {
  const CREDS = { apiKey: 'trader1', password: 'pw', serverUrl: 'https://dx.example-firm.com/some/path' }

  it('logs in under /dxsca-web and sends the DXAPI session header', async () => {
    bodyToReturn = { ...CREDS, op: 'metrics', account: 'default:ACC 1' }
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/login')) return { sessionToken: 'dx-session', timeout: '00:30:00' }
      if (url.includes('/metrics')) return { metrics: [{ account: 'default:ACC 1', balance: 100, equity: 101 }] }
      if (url.includes('/users/')) return { userDetails: [{ accounts: [{ account: 'default:ACC 1', baseCurrency: 'EUR' }] }] }
      throw new Error(`unexpected ${url}`)
    })
    const res = (await routes.dxtrade!(ev())) as Record<string, unknown>
    expect(res).toMatchObject({ balance: 100, equity: 101, baseCurrency: 'EUR' })
    const [loginUrl, loginOpts] = callArgs(0)
    expect(loginUrl).toBe('https://dx.example-firm.com/dxsca-web/login') // path from the user is dropped
    expect(loginOpts.body).toEqual({ username: 'trader1', domain: 'default', password: 'pw' })
    const [mUrl, mOpts] = callArgs(1)
    expect(mUrl).toBe('https://dx.example-firm.com/dxsca-web/accounts/default%3AACC%201/metrics')
    expect(mOpts.query).toEqual({ 'include-positions': 'true' })
    expect(headersOf(mOpts).Authorization).toBe('DXAPI dx-session')
    expect(JSON.stringify(res)).not.toContain('dx-session')
  })

  it('refuses private hosts and odd domains before the network', async () => {
    for (const body of [
      { ...CREDS, serverUrl: 'https://192.168.1.10', op: 'accounts' },
      { ...CREDS, domain: 'a/b', op: 'accounts' },
      { ...CREDS, op: 'orders' }
    ]) {
      bodyToReturn = body
      expect((await rejection(() => routes.dxtrade!(ev()))).statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/ctrader (exchange + validation)', () => {
  it('exchanges the consent code at openapi.ctrader.com and returns only the access token', async () => {
    bodyToReturn = { apiKey: 'cid', secret: 'csec', op: 'exchange', code: 'one-time', redirectUri: 'https://x.nexow.ai/oauth/ctrader' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'ct-access', refreshToken: 'ct-refresh', expiresIn: 2628000 })
    const res = await routes.ctrader!(ev())
    expect(res).toEqual({ accessToken: 'ct-access' })
    const [url, opts] = callArgs(0)
    expect(url).toBe('https://openapi.ctrader.com/apps/token')
    expect(opts.query).toMatchObject({ grant_type: 'authorization_code', code: 'one-time', client_id: 'cid', client_secret: 'csec' })
  })

  it('treats a HTTP-200 errorCode as a failed authorization', async () => {
    bodyToReturn = { apiKey: 'cid', secret: 'csec', op: 'exchange', code: 'c', redirectUri: 'https://x.nexow.ai/oauth/ctrader' }
    fetchMock.mockResolvedValueOnce({ errorCode: 'INVALID_REQUEST', description: 'Malformed client_id parameter' })
    const err = await rejection(() => routes.ctrader!(ev()))
    expect(err.statusCode).toBe(401)
    expect(dumpError(err)).not.toContain('csec')
  })

  it('refuses a foreign redirect URI, missing token and bad ids before the network', async () => {
    for (const body of [
      { apiKey: 'cid', secret: 's', op: 'exchange', code: 'c', redirectUri: 'https://evil.test/steal' },
      { apiKey: 'cid', secret: 's', op: 'accounts' },
      { apiKey: 'cid', secret: 's', accessToken: 't', op: 'snapshot', accountId: 'x' },
      { apiKey: 'cid', secret: 's', accessToken: 't', op: 'trade' }
    ]) {
      bodyToReturn = body
      expect((await rejection(() => routes.ctrader!(ev()))).statusCode).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// A scripted cTrader endpoint: answers each JSON request by payloadType.
describe('ctraderSnapshot over a fake socket', () => {
  const sent: { url: string; frames: { payloadType: number; payload: Record<string, unknown> }[] } = { url: '', frames: [] }
  const realWs = (globalThis as Record<string, unknown>).WebSocket

  class FakeSocket {
    private listeners: Record<string, ((ev: { data?: unknown }) => void)[]> = {}
    constructor(url: string) {
      sent.url = url
      setTimeout(() => this.emit('open', {}), 0)
    }
    addEventListener(type: string, fn: (ev: { data?: unknown }) => void) {
      ;(this.listeners[type] ??= []).push(fn)
    }
    private emit(type: string, ev: { data?: unknown }) {
      for (const fn of this.listeners[type] ?? []) fn(ev)
    }
    send(raw: string): unknown {
      const msg = JSON.parse(raw) as { clientMsgId: string; payloadType: number; payload: Record<string, unknown> }
      sent.frames.push(msg)
      const reply = (payloadType: number, payload: Record<string, unknown>) =>
        setTimeout(() => this.emit('message', { data: JSON.stringify({ clientMsgId: msg.clientMsgId, payloadType, payload }) }), 0)
      // A heartbeat in between must be ignored.
      setTimeout(() => this.emit('message', { data: JSON.stringify({ payloadType: PT.HEARTBEAT }) }), 0)
      switch (msg.payloadType) {
        case PT.APP_AUTH_REQ:
          return reply(PT.APP_AUTH_RES, {})
        case PT.ACCOUNT_AUTH_REQ:
          return reply(PT.ACCOUNT_AUTH_RES, { ctidTraderAccountId: 5 })
        case PT.TRADER_REQ:
          return reply(PT.TRADER_RES, { trader: { ctidTraderAccountId: 5, balance: 1000000, moneyDigits: 2, depositAssetId: 3 } })
        case PT.RECONCILE_REQ:
          return reply(PT.RECONCILE_RES, { position: [{ positionId: 9, tradeData: { symbolId: 1, volume: 100000, tradeSide: 1 } }] })
        case PT.UNREALIZED_PNL_REQ:
          return reply(PT.UNREALIZED_PNL_RES, { positionUnrealizedPnL: [{ positionId: 9, netUnrealizedPnL: 1234 }], moneyDigits: 2 })
        case PT.ASSET_LIST_REQ:
          return reply(PT.ASSET_LIST_RES, { asset: [{ assetId: 3, name: 'USD' }] })
        case PT.SYMBOLS_LIST_REQ:
          return reply(PT.SYMBOLS_LIST_RES, { symbol: [{ symbolId: 1, symbolName: 'EURUSD' }, { symbolId: 2, symbolName: 'GBPUSD' }] })
        default:
          return reply(PT.ERROR_RES, { errorCode: 'UNSUPPORTED' })
      }
    }
    close() {}
  }

  beforeEach(() => {
    sent.frames = []
    ;(globalThis as Record<string, unknown>).WebSocket = FakeSocket
  })
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).WebSocket = realWs
  })

  it('authorizes app then account and gathers trader, positions, P/L, currency and names', async () => {
    const snap = await ctraderSnapshot({ clientId: 'cid', clientSecret: 'cs', accessToken: 'tok' }, 5, false)
    expect(sent.url).toBe('wss://demo.ctraderapi.com:5036')
    expect(sent.frames[0]).toMatchObject({ payloadType: PT.APP_AUTH_REQ, payload: { clientId: 'cid', clientSecret: 'cs' } })
    expect(sent.frames[1]).toMatchObject({ payloadType: PT.ACCOUNT_AUTH_REQ, payload: { ctidTraderAccountId: 5, accessToken: 'tok' } })
    // Read-only: nothing but auth + read requests ever leaves.
    const types = new Set(sent.frames.map((f) => f.payloadType))
    for (const t of types) {
      expect([PT.APP_AUTH_REQ, PT.ACCOUNT_AUTH_REQ, PT.TRADER_REQ, PT.RECONCILE_REQ, PT.UNREALIZED_PNL_REQ, PT.ASSET_LIST_REQ, PT.SYMBOLS_LIST_REQ]).toContain(t)
    }
    expect(snap.currency).toBe('USD')
    expect(snap.symbols).toEqual({ '1': 'EURUSD' })
    expect(snap.pnl).toEqual([{ positionId: 9, netUnrealizedPnL: 1234 }])
    expect(snap.pnlMoneyDigits).toBe(2)
  })

  it('maps an auth ErrorRes to a 401 asking to authorize again', async () => {
    class Refusing extends FakeSocket {
      override send(raw: string) {
        const msg = JSON.parse(raw) as { clientMsgId: string }
        setTimeout(
          () =>
            (this as unknown as { emit: (t: string, e: { data: string }) => void }).emit('message', {
              data: JSON.stringify({ clientMsgId: msg.clientMsgId, payloadType: PT.ERROR_RES, payload: { errorCode: 'CH_ACCESS_TOKEN_INVALID' } })
            }),
          0
        )
      }
    }
    ;(globalThis as Record<string, unknown>).WebSocket = Refusing
    const err = await rejection(() => ctraderSnapshot({ clientId: 'c', clientSecret: 's', accessToken: 'old' }, 5, true))
    expect(err.statusCode).toBe(401)
    expect(err.message).toMatch(/authorize the account again/)
  })
})
