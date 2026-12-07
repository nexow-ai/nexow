// cTrader Open API — server-only client (JSON over WebSocket), read-only.
//
// cTrader has no REST trading API: the Open API is a message protocol on
// live.ctraderapi.com / demo.ctraderapi.com, port 5035 for Protobuf and port
// 5036 for JSON (both accept TCP or WebSocket). We speak JSON, so no protobuf
// codec is needed. Every message is { clientMsgId, payloadType, payload }.
// Verified against help.ctrader.com/open-api (connection, JSON, auth, model and
// message references):
//
//   2100 ApplicationAuthReq { clientId, clientSecret }            → 2101
//   2149 GetAccountListByAccessTokenReq { accessToken }            → 2150 { ctidTraderAccount[] }
//   2102 AccountAuthReq { ctidTraderAccountId, accessToken }       → 2103
//   2121 TraderReq { ctidTraderAccountId }                         → 2122 { trader }
//   2124 ReconcileReq { ctidTraderAccountId }                      → 2125 { position[] }
//   2187 GetPositionUnrealizedPnLReq { ctidTraderAccountId }       → 2188 { positionUnrealizedPnL[], moneyDigits }
//   2112 AssetListReq { ctidTraderAccountId }                      → 2113 { asset[] }
//   2114 SymbolsListReq { ctidTraderAccountId }                    → 2115 { symbol[] }
//   2142 ErrorRes { errorCode, description }   ·   51 heartbeat (ignored)
//
// Monetary int64 values are scaled by 10^moneyDigits; volumes are in cents.
// Live and demo are separate hosts — an account must be read on the host its
// `isLive` flag names. Auth is OAuth 2.0: the user's own Open API application
// (clientId/secret from openapi.ctrader.com) + an access token minted from the
// consent code (https://openapi.ctrader.com/apps/token, valid ~30 days).
//
// Each operation is one short-lived socket: open → app auth → (account auth) →
// requests → close. Same shape as the Rithmic client.

export const CTRADER_HOSTS: Record<'demo' | 'live', string> = {
  demo: 'wss://demo.ctraderapi.com:5036',
  live: 'wss://live.ctraderapi.com:5036'
}
export const CTRADER_TOKEN_URL = 'https://openapi.ctrader.com/apps/token'

export const PT = {
  HEARTBEAT: 51,
  APP_AUTH_REQ: 2100,
  APP_AUTH_RES: 2101,
  ACCOUNT_AUTH_REQ: 2102,
  ACCOUNT_AUTH_RES: 2103,
  ASSET_LIST_REQ: 2112,
  ASSET_LIST_RES: 2113,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOLS_LIST_RES: 2115,
  TRADER_REQ: 2121,
  TRADER_RES: 2122,
  RECONCILE_REQ: 2124,
  RECONCILE_RES: 2125,
  ERROR_RES: 2142,
  ACCOUNTS_BY_TOKEN_REQ: 2149,
  ACCOUNTS_BY_TOKEN_RES: 2150,
  UNREALIZED_PNL_REQ: 2187,
  UNREALIZED_PNL_RES: 2188
} as const

const OP_TIMEOUT_MS = 20_000

function upstreamError(message: string, statusCode: number): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = statusCode
  return e
}

interface Frame {
  clientMsgId?: string
  payloadType?: number
  payload?: Record<string, unknown>
}

/** One JSON socket. `request` resolves with the payload of the response whose
 *  clientMsgId matches, or rejects on ErrorRes / timeout / close. */
class CtraderSocket {
  private ws: WebSocket
  private seq = 0
  private pending = new Map<string, { expect: number; resolve: (p: Record<string, unknown>) => void; reject: (e: Error) => void }>()
  private ready: Promise<void>

  constructor(url: string) {
    if (typeof WebSocket === 'undefined') throw upstreamError('WebSocket is unavailable in this runtime', 500)
    this.ws = new WebSocket(url)
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve())
      this.ws.addEventListener('error', () => reject(upstreamError('Could not reach the cTrader Open API', 502)))
    })
    this.ws.addEventListener('message', (ev: MessageEvent) => this.onMessage(ev.data))
    this.ws.addEventListener('close', () => this.failAll(upstreamError('cTrader closed the connection', 502)))
  }

  private onMessage(data: unknown): void {
    let frame: Frame
    try {
      frame = JSON.parse(typeof data === 'string' ? data : String(data)) as Frame
    } catch {
      return
    }
    if (frame.payloadType === PT.HEARTBEAT) return
    const waiter = frame.clientMsgId ? this.pending.get(frame.clientMsgId) : undefined
    if (!waiter) return
    this.pending.delete(frame.clientMsgId as string)
    const payload = frame.payload ?? {}
    if (frame.payloadType === PT.ERROR_RES || frame.payloadType === 50) {
      const code = String(payload.errorCode ?? 'ERROR')
      const auth = /TOKEN|AUTH|PERMISSION/i.test(code)
      waiter.reject(
        upstreamError(
          auth
            ? `cTrader refused the authorization (${code}) — authorize the account again`
            : `cTrader error ${code}${payload.description ? `: ${String(payload.description)}` : ''}`,
          auth ? 401 : 502
        )
      )
    } else if (frame.payloadType !== waiter.expect) {
      waiter.reject(upstreamError(`Unexpected cTrader response ${frame.payloadType}`, 502))
    } else {
      waiter.resolve(payload)
    }
  }

  private failAll(err: Error): void {
    for (const w of this.pending.values()) w.reject(err)
    this.pending.clear()
  }

  async request(payloadType: number, expect: number, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ready
    const clientMsgId = `nx${++this.seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(clientMsgId)
        reject(upstreamError('cTrader did not answer in time', 504))
      }, OP_TIMEOUT_MS)
      this.pending.set(clientMsgId, {
        expect,
        resolve: (p) => {
          clearTimeout(timer)
          resolve(p)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      this.ws.send(JSON.stringify({ clientMsgId, payloadType, payload }))
    })
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // already closed
    }
  }
}

export interface CtraderCreds {
  clientId: string
  clientSecret: string
  accessToken: string
}

async function withSocket<T>(host: 'demo' | 'live', creds: CtraderCreds, fn: (s: CtraderSocket) => Promise<T>): Promise<T> {
  const s = new CtraderSocket(CTRADER_HOSTS[host])
  try {
    await s.request(PT.APP_AUTH_REQ, PT.APP_AUTH_RES, { clientId: creds.clientId, clientSecret: creds.clientSecret })
    return await fn(s)
  } finally {
    s.close()
  }
}

export interface CtraderAccountRow {
  ctidTraderAccountId?: number
  isLive?: boolean
  traderLogin?: number
  brokerTitleShort?: string
}

/** Accounts the access token was granted (the list is the same on both hosts). */
export async function ctraderAccounts(creds: CtraderCreds): Promise<CtraderAccountRow[]> {
  const res = await withSocket('live', creds, (s) =>
    s.request(PT.ACCOUNTS_BY_TOKEN_REQ, PT.ACCOUNTS_BY_TOKEN_RES, { accessToken: creds.accessToken })
  )
  return Array.isArray(res.ctidTraderAccount) ? (res.ctidTraderAccount as CtraderAccountRow[]) : []
}

export interface CtraderSnapshot {
  trader: Record<string, unknown>
  currency: string
  positions: Record<string, unknown>[]
  pnl: { positionId?: number; netUnrealizedPnL?: number; grossUnrealizedPnL?: number }[]
  pnlMoneyDigits?: number
  symbols: Record<string, string>
}

/** Trader state + open positions (+ their unrealized P/L) for one account. */
export async function ctraderSnapshot(
  creds: CtraderCreds,
  accountId: number,
  isLive: boolean
): Promise<CtraderSnapshot> {
  return withSocket(isLive ? 'live' : 'demo', creds, async (s) => {
    const ctidTraderAccountId = accountId
    await s.request(PT.ACCOUNT_AUTH_REQ, PT.ACCOUNT_AUTH_RES, { ctidTraderAccountId, accessToken: creds.accessToken })
    const [traderRes, reconcile, pnlRes, assets] = await Promise.all([
      s.request(PT.TRADER_REQ, PT.TRADER_RES, { ctidTraderAccountId }),
      s.request(PT.RECONCILE_REQ, PT.RECONCILE_RES, { ctidTraderAccountId }),
      s.request(PT.UNREALIZED_PNL_REQ, PT.UNREALIZED_PNL_RES, { ctidTraderAccountId }),
      s.request(PT.ASSET_LIST_REQ, PT.ASSET_LIST_RES, { ctidTraderAccountId })
    ])
    const trader = (traderRes.trader ?? {}) as Record<string, unknown>
    const positions = Array.isArray(reconcile.position) ? (reconcile.position as Record<string, unknown>[]) : []
    const asset = (Array.isArray(assets.asset) ? (assets.asset as { assetId?: number; name?: string }[]) : []).find(
      (a) => a.assetId === trader.depositAssetId
    )
    const symbols: Record<string, string> = {}
    if (positions.length) {
      const list = await s.request(PT.SYMBOLS_LIST_REQ, PT.SYMBOLS_LIST_RES, { ctidTraderAccountId })
      const wanted = new Set(positions.map((p) => String((p.tradeData as { symbolId?: number } | undefined)?.symbolId)))
      for (const sym of (Array.isArray(list.symbol) ? list.symbol : []) as { symbolId?: number; symbolName?: string }[]) {
        if (sym.symbolId != null && sym.symbolName && wanted.has(String(sym.symbolId))) symbols[String(sym.symbolId)] = sym.symbolName
      }
    }
    return {
      trader,
      currency: asset?.name ?? '',
      positions,
      pnl: Array.isArray(pnlRes.positionUnrealizedPnL) ? (pnlRes.positionUnrealizedPnL as CtraderSnapshot['pnl']) : [],
      pnlMoneyDigits: Number(pnlRes.moneyDigits),
      symbols
    }
  })
}

/** Exchange the one-time consent code for tokens. The endpoint answers HTTP 200
 *  with `errorCode` on failure, so success is "accessToken present". */
export async function ctraderExchangeCode(opts: {
  code: string
  redirectUri: string
  clientId: string
  clientSecret: string
}): Promise<{ accessToken: string }> {
  const res = await $fetch<{ accessToken?: string; refreshToken?: string; errorCode?: string; description?: string }>(
    CTRADER_TOKEN_URL,
    {
      method: 'GET',
      query: {
        grant_type: 'authorization_code',
        code: opts.code,
        redirect_uri: opts.redirectUri,
        client_id: opts.clientId,
        client_secret: opts.clientSecret
      },
      headers: { Accept: 'application/json' }
    }
  )
  if (!res?.accessToken) {
    throw upstreamError(`cTrader authorization failed${res?.errorCode ? ` (${res.errorCode})` : ''}`, 401)
  }
  return { accessToken: res.accessToken }
}
