// Server-only client for Rithmic's R | Protocol API. Rithmic is "local" in neither
// the IB nor the IQFeed sense — it's a remote, low-latency futures venue — but it
// still can't be called from the browser the way OANDA/Alpaca are: its API has NO
// REST/JSON surface at all. Every request and response is a Protocol Buffers message
// exchanged over a TLS WebSocket, framed as `int32 BE length || body` and dispatched
// by an int32 `template_id` (see server/utils/rithmicProto.ts for the wire codec).
//
// Rithmic splits work across separate "plants", each its own WebSocket + login:
//   HISTORY_PLANT  -> historical OHLC time bars (replay)
//   TICKER_PLANT   -> front-month contract resolution (and live ticks, unused here)
//   ORDER_PLANT    -> account list + order placement / exit
//   PNL_PLANT      -> position + account P&L snapshots
// We model each operation as a short-lived connection: open WS -> login to the plant
// -> run the op -> logout -> close, mirroring the IQFeed "connect, run, close" shape.
// A heartbeat keeps longer operations (a multi-page history replay) alive.
//
// Why server-side and not browser-direct: WebSockets aren't CORS-gated and Rithmic's
// cert is publicly trusted, so a browser COULD in principle open the socket — but
// (a) whether the production gateway accepts an arbitrary web Origin is unverified,
// and (b) the protobuf + heartbeat state is better kept off the client. So this
// routes through the Nitro proxy (server/api/connections/rithmic.post.ts); the
// username/password transit it but are never persisted. The gateway host is locked
// to *.rithmic.com so the proxy can't be turned into an SSRF gadget.
//
// IMPORTANT: Rithmic requires an approved `app_name`/`app_version` (granted after
// their conformance test) and the test gateway carries no historical data, so this
// path cannot be exercised end-to-end in CI. The wire codec is what's unit-tested;
// this orchestration is built faithfully to the published protocol (verified against
// the Rithmic-distributed .proto files) but should be validated live before trusting.

import { ProtoReader, ProtoWriter, frameMessage, unframeMessage } from './rithmicProto'

// --- Protocol constants -----------------------------------------------------

/** RequestLogin.infra_type (SysInfraType enum). */
export const INFRA = { TICKER: 1, ORDER: 2, HISTORY: 3, PNL: 4 } as const

/** template_id values for the messages this client speaks. */
const T = {
  LOGIN: 10,
  RESP_LOGIN: 11,
  LOGOUT: 12,
  HEARTBEAT: 18,
  RESP_HEARTBEAT: 19,
  REJECT: 75,
  FORCED_LOGOUT: 77,
  REQ_FRONT_MONTH: 113,
  RESP_FRONT_MONTH: 114,
  REQ_TIME_BAR_REPLAY: 202,
  RESP_TIME_BAR_REPLAY: 203,
  REQ_LOGIN_INFO: 300,
  RESP_LOGIN_INFO: 301,
  REQ_ACCOUNT_LIST: 302,
  RESP_ACCOUNT_LIST: 303,
  REQ_NEW_ORDER: 312,
  RESP_NEW_ORDER: 313,
  REQ_EXIT_POSITION: 3504,
  RESP_EXIT_POSITION: 3505,
  REQ_PNL_SNAPSHOT: 402,
  RESP_PNL_SNAPSHOT: 403,
  INSTRUMENT_PNL: 450,
  ACCOUNT_PNL: 451
} as const

// Field tags (Rithmic's large PB_OFFSET+MNM ids), grouped by purpose.
const F = {
  templateId: 154467,
  userMsg: 132760,
  rpCode: 132766,
  rqHandlerRpCode: 132764,
  // login
  templateVersion: 153634,
  user: 131003,
  password: 130004,
  appName: 130002,
  appVersion: 131803,
  systemName: 153628,
  infraType: 153621,
  osPlatform: 144020,
  fcmId: 154013,
  ibId: 154014,
  userType: 154036,
  heartbeatInterval: 153633,
  // instruments / bars
  symbol: 110100,
  exchange: 110101,
  barType: 119200,
  barTypePeriod: 119112,
  startIndex: 153002,
  finishIndex: 153003,
  timeOrder: 149307,
  marker: 119100,
  volume: 119110,
  openPrice: 100019,
  closePrice: 100021,
  highPrice: 100012,
  lowPrice: 100013,
  tradingSymbol: 157095,
  tradingExchange: 157096,
  // accounts / orders / pnl
  accountId: 154008,
  accountName: 154002,
  accountCurrency: 154383,
  quantity: 112004,
  price: 110306,
  transactionType: 112003,
  duration: 112005,
  priceType: 112008,
  manualOrAuto: 154710,
  basketId: 110300,
  isSnapshot: 110121,
  netQuantity: 156967,
  openPositionQuantity: 156962,
  avgOpenFillPrice: 154434,
  openPositionPnl: 156961,
  dayPnl: 157956,
  accountBalance: 156970,
  marginBalance: 156977,
  availableBuyingPower: 157015,
  cashOnHand: 156971
} as const

/** RequestTimeBarReplay.BarType. */
export const BAR_TYPE = { SECOND: 1, MINUTE: 2, DAILY: 3, WEEKLY: 4 } as const
/** RequestNewOrder.TransactionType / Duration / PriceType. */
export const TXN = { BUY: 1, SELL: 2 } as const
export const DURATION = { DAY: 1, GTC: 2, IOC: 3, FOK: 4 } as const
export const PRICE_TYPE = { LIMIT: 1, MARKET: 2, STOP_LIMIT: 3, STOP_MARKET: 4 } as const
const TIME_ORDER_FORWARDS = 1
const MANUAL = 1

// --- Credential / request normalization (pure, exported for tests) ----------

export interface RithmicCreds {
  gateway: string
  system: string
  user: string
  password: string
  appName: string
  appVersion: string
}

/** Validate + normalize the gateway URL. Must be wss:// under rithmic.com (so this
 *  proxy can never be pointed at an arbitrary internal host). Returns `wss://host:port`. */
export function normalizeGateway(raw: string | undefined): string {
  const value = (raw ?? '').trim()
  if (!value) throw new Error('A Rithmic gateway URL is required')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid Rithmic gateway URL')
  }
  if (url.protocol !== 'wss:') throw new Error('Rithmic gateway must be a wss:// URL')
  const host = url.hostname.toLowerCase()
  if (host !== 'rithmic.com' && !host.endsWith('.rithmic.com')) {
    throw new Error('Rithmic gateway host must be under rithmic.com')
  }
  return `wss://${host}:${url.port || '443'}`
}

/** Rithmic encodes demo vs live in the system name, not a flag: the Test / Paper
 *  Trading systems are practice, everything else is live. */
export function deriveEnvironment(system: string | undefined): 'practice' | 'live' {
  return /\b(test|paper|demo)\b/i.test(system ?? '') ? 'practice' : 'live'
}

/** Pull + validate the credentials shared by every op. */
export function normalizeCreds(body: Record<string, unknown>): RithmicCreds {
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '')
  const gateway = normalizeGateway(str('gateway'))
  const system = str('system')
  const user = str('user')
  const password = str('password')
  const appName = str('appName')
  if (!system) throw new Error('A Rithmic system name is required')
  if (!user || !password) throw new Error('A Rithmic username and password are required')
  if (!appName) throw new Error('A Rithmic app name is required (granted by Rithmic on conformance)')
  return { gateway, system, user, password, appName, appVersion: str('appVersion') || '1.0.0.0' }
}

// --- Normalized result shapes (what the proxy returns to the adapter) -------

export interface RithmicBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}
export interface RithmicAccount {
  id: string
  name?: string
  currency?: string
}
export interface RithmicPosition {
  symbol: string
  exchange?: string
  netQuantity: number
  avgPrice: number
  openPnl: number
  dayPnl: number
}
export interface RithmicAccountSummary {
  accountId: string
  netQuantity: number
  balance: number
  margin: number
  buyingPower: number
  openPnl: number
  dayPnl: number
  cash: number
}

// --- The WebSocket connection -----------------------------------------------

const CONNECT_TIMEOUT_MS = 15_000
const RESPONSE_TIMEOUT_MS = 20_000
const HEARTBEAT_MS = 10_000

interface Waiter {
  resolve: (r: ProtoReader) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** A single live WebSocket to one Rithmic plant. Decodes inbound frames, answers
 *  heartbeats inline, and exposes `next()` — the next non-heartbeat message. Each op
 *  uses one of these for its lifetime, then `end()`s it. */
class RithmicSocket {
  private ws: WebSocket
  private inbox: ProtoReader[] = []
  private waiters: Waiter[] = []
  private failed: Error | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null
  readonly ready: Promise<void>

  constructor(url: string) {
    if (typeof WebSocket === 'undefined') {
      throw new Error('WebSocket is unavailable in this runtime')
    }
    this.ws = new WebSocket(url)
    this.ws.binaryType = 'arraybuffer'
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('Timed out connecting to the Rithmic gateway'))
        reject(this.failed!)
      }, CONNECT_TIMEOUT_MS)
      this.ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      })
      this.ws.addEventListener('error', () => {
        clearTimeout(timer)
        const e = new Error('Could not reach the Rithmic gateway — check the gateway URL and your network')
        this.fail(e)
        reject(e)
      })
    })
    this.ws.addEventListener('message', (ev) => this.onMessage(ev as MessageEvent))
    this.ws.addEventListener('close', () => this.fail(new Error('Rithmic connection closed')))
  }

  private onMessage(ev: MessageEvent): void {
    let reader: ProtoReader
    try {
      const data = ev.data
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as ArrayBufferLike)
      reader = new ProtoReader(unframeMessage(bytes))
    } catch {
      return // drop a frame we can't parse rather than tearing down the op
    }
    const tid = reader.templateId()
    if (tid === T.RESP_HEARTBEAT) return // server ack to our heartbeat — ignore
    if (tid === T.HEARTBEAT) {
      this.sendHeartbeat() // server-initiated heartbeat — answer it
      return
    }
    if (tid === T.FORCED_LOGOUT) {
      this.fail(new Error('Rithmic forced logout — the account has too many concurrent API sessions'))
      return
    }
    if (tid === T.REJECT) {
      const rp = reader.strings(F.rpCode)
      this.fail(new Error(`Rithmic rejected the request${rp.length ? `: ${rp.join(' ')}` : ''}`))
      return
    }
    const waiter = this.waiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(reader)
    } else {
      this.inbox.push(reader)
    }
  }

  private fail(err: Error): void {
    if (this.failed) return
    this.failed = err
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    try {
      this.ws.close()
    } catch {
      // already closing
    }
  }

  send(body: Uint8Array): void {
    if (this.failed) throw this.failed
    // frameMessage allocates a fresh, exact-length buffer (byteOffset 0), so its
    // ArrayBuffer is exactly the frame — send that (a plain ArrayBuffer satisfies
    // WebSocket.send's BufferSource overload, unlike a generic Uint8Array view).
    this.ws.send(frameMessage(body).buffer as ArrayBuffer)
  }

  /** The next non-heartbeat message, or a rejection on failure / timeout. */
  next(timeoutMs = RESPONSE_TIMEOUT_MS): Promise<ProtoReader> {
    if (this.failed) return Promise.reject(this.failed)
    const queued = this.inbox.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise<ProtoReader>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer)
        if (idx >= 0) this.waiters.splice(idx, 1)
        reject(new Error('Timed out waiting for a Rithmic response'))
      }, timeoutMs)
      this.waiters.push({ resolve, reject, timer })
    })
  }

  sendHeartbeat(): void {
    if (this.failed) return
    const ssboe = Math.floor(Date.now() / 1000)
    try {
      this.send(new ProtoWriter().int(F.templateId, T.HEARTBEAT).int(150100, ssboe).finish())
    } catch {
      // socket gone — the next op call will surface it
    }
  }

  startHeartbeat(): void {
    if (this.heartbeat) return
    this.heartbeat = setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS)
  }

  /** Best-effort logout + close. */
  end(): void {
    try {
      if (!this.failed) this.send(new ProtoWriter().int(F.templateId, T.LOGOUT).finish())
    } catch {
      // ignore
    }
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    try {
      this.ws.close()
    } catch {
      // already closing
    }
  }
}

interface LoggedIn {
  sock: RithmicSocket
  fcmId: string
  ibId: string
}

/** Open a fresh socket and log into one plant. Throws a friendly error on bad creds
 *  or an unreachable gateway. Starts the keep-alive heartbeat on success. */
async function connectLogin(creds: RithmicCreds, infraType: number): Promise<LoggedIn> {
  const sock = new RithmicSocket(creds.gateway)
  try {
    await sock.ready
    sock.send(
      new ProtoWriter()
        .int(F.templateId, T.LOGIN)
        .string(F.templateVersion, '3.9')
        .string(F.user, creds.user)
        .string(F.password, creds.password)
        .string(F.systemName, creds.system)
        .string(F.appName, creds.appName)
        .string(F.appVersion, creds.appVersion)
        .int(F.infraType, infraType)
        .string(F.osPlatform, 'Nexow')
        .finish()
    )
    const res = await sock.next()
    if (res.templateId() !== T.RESP_LOGIN) {
      throw new Error('Unexpected response to Rithmic login')
    }
    const rp = res.strings(F.rpCode)
    if (rp.length && rp[0] !== '0') {
      throw new Error(`Rithmic login failed: ${rp.join(' ')}`)
    }
    sock.startHeartbeat()
    return { sock, fcmId: res.string(F.fcmId) ?? '', ibId: res.string(F.ibId) ?? '' }
  } catch (err) {
    sock.end()
    throw err
  }
}

// --- Operations -------------------------------------------------------------

export interface HistoryArgs {
  symbol: string
  exchange: string
  barType: number
  period: number
  startIndex: number
  finishIndex: number
  maxBars: number
}

/** Replay historical time bars, paginating across Rithmic's ~10k-bar response cap.
 *  Data bars arrive as ResponseTimeBarReplay (203) messages carrying OHLC; the page
 *  terminates with a barless 203 whose rp_code is set (success '0', no-data '7', or
 *  an error). `marker` is the bar's epoch-second boundary, used as the candle time. */
async function replayHistory(login: LoggedIn, a: HistoryArgs): Promise<RithmicBar[]> {
  const bars: RithmicBar[] = []
  let start = a.startIndex
  for (let page = 0; page < 8; page++) {
    login.sock.send(
      new ProtoWriter()
        .int(F.templateId, T.REQ_TIME_BAR_REPLAY)
        .string(F.userMsg, 'nexow')
        .string(F.symbol, a.symbol)
        .string(F.exchange, a.exchange)
        .int(F.barType, a.barType)
        .int(F.barTypePeriod, a.period)
        .int(F.startIndex, start)
        .int(F.finishIndex, a.finishIndex)
        .int(F.timeOrder, TIME_ORDER_FORWARDS)
        .finish()
    )
    let pageBars = 0
    let lastMarker = 0
    for (;;) {
      const r = await login.sock.next()
      if (r.templateId() !== T.RESP_TIME_BAR_REPLAY) continue
      const rp = r.strings(F.rpCode)
      if (rp.length) {
        // Barless terminal message — rp_code is present only on the page terminator.
        if (rp[0] !== '0' && rp[0] !== '7' && bars.length === 0 && pageBars === 0) {
          throw new Error(`Rithmic returned no history (${rp.join(' ')})`)
        }
        break
      }
      const marker = r.int32(F.marker)
      const open = r.double(F.openPrice)
      const high = r.double(F.highPrice)
      const low = r.double(F.lowPrice)
      const close = r.double(F.closePrice)
      if (
        marker !== undefined &&
        [open, high, low, close].every((v): v is number => typeof v === 'number' && Number.isFinite(v))
      ) {
        bars.push({ time: marker, open: open!, high: high!, low: low!, close: close!, volume: r.uint(F.volume) ?? 0 })
        if (marker > lastMarker) lastMarker = marker
        pageBars++
      }
    }
    // Stop unless the page filled and there's clearly more range to cover.
    if (pageBars === 0 || bars.length >= a.maxBars) break
    if (lastMarker <= start || lastMarker >= a.finishIndex) break
    start = lastMarker + 1
  }
  return bars
}

/** Resolve a root contract (e.g. ES / CME) to its front-month trading symbol
 *  (e.g. ESM5) via the ticker plant. Returns the input unchanged if Rithmic gives
 *  nothing (e.g. during an exchange maintenance window). */
async function resolveFrontMonth(login: LoggedIn, symbol: string, exchange: string): Promise<{ symbol: string; exchange: string }> {
  login.sock.send(
    new ProtoWriter()
      .int(F.templateId, T.REQ_FRONT_MONTH)
      .string(F.userMsg, 'nexow')
      .string(F.symbol, symbol)
      .string(F.exchange, exchange)
      .finish()
  )
  for (;;) {
    const r = await login.sock.next()
    if (r.templateId() !== T.RESP_FRONT_MONTH) continue
    const rp = r.strings(F.rpCode)
    if (rp.length && rp[0] !== '0') throw new Error(`Rithmic front-month lookup failed: ${rp.join(' ')}`)
    return { symbol: r.string(F.tradingSymbol) || symbol, exchange: r.string(F.tradingExchange) || exchange }
  }
}

/** Enumerate the accounts the login can trade. Reads user_type from login-info, then
 *  streams account-list rows until the rp_code-tagged terminator. */
async function listAccounts(login: LoggedIn): Promise<RithmicAccount[]> {
  login.sock.send(new ProtoWriter().int(F.templateId, T.REQ_LOGIN_INFO).string(F.userMsg, 'nexow').finish())
  let userType = 3 // USER_TYPE_TRADER
  let { fcmId, ibId } = login
  for (;;) {
    const r = await login.sock.next()
    if (r.templateId() !== T.RESP_LOGIN_INFO) continue
    userType = r.int32(F.userType) ?? 3
    fcmId = r.string(F.fcmId) || fcmId
    ibId = r.string(F.ibId) || ibId
    break
  }
  login.sock.send(
    new ProtoWriter()
      .int(F.templateId, T.REQ_ACCOUNT_LIST)
      .string(F.userMsg, 'nexow')
      .string(F.fcmId, fcmId)
      .string(F.ibId, ibId)
      .int(F.userType, userType)
      .finish()
  )
  const accounts: RithmicAccount[] = []
  for (;;) {
    const r = await login.sock.next()
    if (r.templateId() !== T.RESP_ACCOUNT_LIST) continue
    const id = r.string(F.accountId)
    if (id) accounts.push({ id, name: r.string(F.accountName), currency: r.string(F.accountCurrency) })
    if (r.strings(F.rpCode)[0] === '0') break // rp_code is set only on the terminator
  }
  return accounts
}

/** A point-in-time P&L snapshot: per-instrument positions (450) and account-level
 *  summary (451), ended by ResponsePnLPositionSnapshot (403). A missing terminator
 *  falls back to the response timeout and returns whatever arrived. */
async function pnlSnapshot(
  login: LoggedIn,
  accountId: string
): Promise<{ positions: RithmicPosition[]; account?: RithmicAccountSummary }> {
  login.sock.send(
    new ProtoWriter()
      .int(F.templateId, T.REQ_PNL_SNAPSHOT)
      .string(F.userMsg, 'nexow')
      .string(F.fcmId, login.fcmId)
      .string(F.ibId, login.ibId)
      .string(F.accountId, accountId)
      .finish()
  )
  const positions: RithmicPosition[] = []
  let account: RithmicAccountSummary | undefined
  for (;;) {
    let r: ProtoReader
    try {
      r = await login.sock.next()
    } catch {
      break // timeout / close — return what we have (snapshots can be terse)
    }
    const tid = r.templateId()
    if (tid === T.RESP_PNL_SNAPSHOT) break
    if (tid === T.INSTRUMENT_PNL) {
      const net = r.int32(F.netQuantity) ?? 0
      if (net !== 0) {
        positions.push({
          symbol: r.string(F.symbol) ?? '',
          exchange: r.string(F.exchange),
          netQuantity: net,
          avgPrice: r.double(F.avgOpenFillPrice) ?? 0,
          openPnl: numStr(r.string(F.openPositionPnl)),
          dayPnl: numStr(r.string(F.dayPnl))
        })
      }
    } else if (tid === T.ACCOUNT_PNL) {
      account = {
        accountId,
        netQuantity: r.int32(F.netQuantity) ?? 0,
        balance: numStr(r.string(F.accountBalance)),
        margin: numStr(r.string(F.marginBalance)),
        buyingPower: numStr(r.string(F.availableBuyingPower)),
        openPnl: numStr(r.string(F.openPositionPnl)),
        dayPnl: numStr(r.string(F.dayPnl)),
        cash: numStr(r.string(F.cashOnHand))
      }
    }
  }
  return { positions, account }
}

export interface OrderArgs {
  accountId: string
  symbol: string
  exchange: string
  quantity: number
  transactionType: number
  priceType: number
  duration: number
  price?: number
}

/** Place one order. ResponseNewOrder (313) acks with a basket_id (the order id) and
 *  an rq_handler/rp code; fills stream separately, so we return the accepted ack. */
async function placeOrder(login: LoggedIn, o: OrderArgs): Promise<{ orderId?: string }> {
  login.sock.send(
    new ProtoWriter()
      .int(F.templateId, T.REQ_NEW_ORDER)
      .string(F.userMsg, 'nexow')
      .string(F.fcmId, login.fcmId)
      .string(F.ibId, login.ibId)
      .string(F.accountId, o.accountId)
      .string(F.symbol, o.symbol)
      .string(F.exchange, o.exchange)
      .int(F.quantity, o.quantity)
      .double(F.price, o.price)
      .int(F.transactionType, o.transactionType)
      .int(F.duration, o.duration)
      .int(F.priceType, o.priceType)
      .int(F.manualOrAuto, MANUAL)
      .finish()
  )
  for (;;) {
    const r = await login.sock.next()
    if (r.templateId() !== T.RESP_NEW_ORDER) continue
    const rp = r.strings(F.rpCode)
    const rqh = r.strings(F.rqHandlerRpCode)
    const code = rp[0] ?? rqh[0]
    if (code && code !== '0') throw new Error(`Rithmic rejected the order: ${(rp.length ? rp : rqh).join(' ')}`)
    return { orderId: r.string(F.basketId) }
  }
}

/** Flatten the net position on a symbol (or the whole account if no symbol). */
async function exitPosition(login: LoggedIn, accountId: string, symbol?: string, exchange?: string): Promise<void> {
  login.sock.send(
    new ProtoWriter()
      .int(F.templateId, T.REQ_EXIT_POSITION)
      .string(F.userMsg, 'nexow')
      .string(F.fcmId, login.fcmId)
      .string(F.ibId, login.ibId)
      .string(F.accountId, accountId)
      .string(F.symbol, symbol ?? '')
      .string(F.exchange, exchange ?? '')
      .int(F.manualOrAuto, MANUAL)
      .finish()
  )
  for (;;) {
    const r = await login.sock.next()
    if (r.templateId() !== T.RESP_EXIT_POSITION) continue
    const rp = r.strings(F.rpCode)
    const rqh = r.strings(F.rqHandlerRpCode)
    const code = rp[0] ?? rqh[0]
    if (code && code !== '0') throw new Error(`Rithmic exit-position failed: ${(rp.length ? rp : rqh).join(' ')}`)
    return
  }
}

function numStr(s: string | undefined): number {
  const n = Number(s)
  return Number.isFinite(n) ? n : 0
}

// --- Public dispatcher (called by the Nitro proxy) --------------------------

export type RithmicOp = 'validate' | 'history' | 'frontMonth' | 'accounts' | 'positions' | 'account' | 'order' | 'exit'

export interface RithmicRequest extends Record<string, unknown> {
  op?: RithmicOp
}

/** Run one Rithmic operation: open the right plant, do the work, close. The proxy
 *  passes the validated body through; each op opens + tears down its own connection. */
export async function runRithmic(body: RithmicRequest): Promise<unknown> {
  const creds = normalizeCreds(body)
  const op = body.op

  if (op === 'validate') {
    // Prove the credentials and enumerate tradable accounts via the order plant; fall
    // back to a history-plant login for data-only users who can't reach the order plant.
    try {
      const login = await connectLogin(creds, INFRA.ORDER)
      try {
        const accounts = await listAccounts(login)
        return { environment: deriveEnvironment(creds.system), accounts }
      } finally {
        login.sock.end()
      }
    } catch (orderErr) {
      const login = await connectLogin(creds, INFRA.HISTORY).catch(() => {
        throw orderErr // surface the more informative order-plant error
      })
      login.sock.end()
      return { environment: deriveEnvironment(creds.system), accounts: [] }
    }
  }

  if (op === 'history') {
    const login = await connectLogin(creds, INFRA.HISTORY)
    try {
      return {
        bars: await replayHistory(login, {
          symbol: String(body.symbol ?? ''),
          exchange: String(body.exchange ?? ''),
          barType: Number(body.barType),
          period: Number(body.period) || 1,
          startIndex: Number(body.startIndex),
          finishIndex: Number(body.finishIndex),
          maxBars: Number(body.maxBars) || 5000
        })
      }
    } finally {
      login.sock.end()
    }
  }

  if (op === 'frontMonth') {
    const login = await connectLogin(creds, INFRA.TICKER)
    try {
      return await resolveFrontMonth(login, String(body.symbol ?? ''), String(body.exchange ?? ''))
    } finally {
      login.sock.end()
    }
  }

  if (op === 'accounts') {
    const login = await connectLogin(creds, INFRA.ORDER)
    try {
      return { accounts: await listAccounts(login) }
    } finally {
      login.sock.end()
    }
  }

  if (op === 'positions' || op === 'account') {
    const login = await connectLogin(creds, INFRA.PNL)
    try {
      const snap = await pnlSnapshot(login, String(body.accountId ?? ''))
      return op === 'positions' ? { positions: snap.positions } : { account: snap.account, positions: snap.positions }
    } finally {
      login.sock.end()
    }
  }

  if (op === 'order') {
    const login = await connectLogin(creds, INFRA.ORDER)
    try {
      return await placeOrder(login, {
        accountId: String(body.accountId ?? ''),
        symbol: String(body.symbol ?? ''),
        exchange: String(body.exchange ?? ''),
        quantity: Number(body.quantity),
        transactionType: Number(body.transactionType),
        priceType: Number(body.priceType),
        duration: Number(body.duration) || DURATION.DAY,
        price: body.price === undefined ? undefined : Number(body.price)
      })
    } finally {
      login.sock.end()
    }
  }

  if (op === 'exit') {
    const login = await connectLogin(creds, INFRA.ORDER)
    try {
      await exitPosition(login, String(body.accountId ?? ''), String(body.symbol ?? '') || undefined, String(body.exchange ?? '') || undefined)
      return { ok: true }
    } finally {
      login.sock.end()
    }
  }

  throw new Error(`Unknown Rithmic op: ${String(op)}`)
}
