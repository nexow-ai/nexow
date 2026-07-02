// Server-only helper for the IQFeed (DTN) historical data bridge.
//
// IQFeed is "local" in the same sense as Interactive Brokers (see
// server/utils/interactiveBrokers.ts): the user runs DTN's IQConnect.exe on their
// OWN machine, and it exposes a set of raw TCP sockets on loopback — the Lookup /
// Historical port (default 9100) is the one we use. The browser cannot open raw
// TCP sockets, so the client forwards a Historical command here and this util
// opens the socket server-side, sends the command, accumulates the CSV response
// until IQFeed's `!ENDMSG!` terminator, and returns the data rows.
//
// As with IB, the host comes from the stored connection, so it is restricted to
// LOOPBACK addresses — this can never become an SSRF gadget pointed at arbitrary
// internal services. This is why IQFeed is "local" but NOT a browser-direct/CORS
// venue (see docs/browser-direct-connectors.md): there is no public host to call.

import { createConnection } from 'node:net'

/** True for hosts that resolve to the local machine — the only place a user's
 *  IQConnect client can run. Anything else is rejected. (Local, not exported, to
 *  avoid colliding with the same-named IB helper under Nitro auto-imports.) */
function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '') // strip IPv6 brackets
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (h === '::1' || h === '0.0.0.0') return true
  return /^127(\.\d{1,3}){3}$/.test(h)
}

/** Only Historical (`H…`) lookup commands are relayed — never the admin or
 *  level-1/level-2 streaming protocols. Matches the documented HxX/HxT verbs. */
const HISTORICAL_COMMAND = /^H[A-Z]{2},/

/** The streaming bridge only relays a `BW` interval-bar watch (its `BR` unwatch is
 *  issued by the server itself on disconnect — never taken from the client). */
const BAR_WATCH_COMMAND = /^BW,/

export interface IqfeedRequest {
  host: string
  port: number
  /** A full IQFeed Historical command WITHOUT its CR/LF terminator. */
  command: string
  /** The request id embedded in `command`; each response line is prefixed with it. */
  requestId: string
  /** Overall socket timeout (connect + transfer). */
  timeoutMs?: number
}

/** Validate + normalize the request. Throws a human-readable Error on bad input. */
export function normalizeIqfeedRequest(body: Partial<IqfeedRequest> | undefined): IqfeedRequest {
  const host = (body?.host ?? '').trim() || '127.0.0.1'
  if (!isLoopbackHost(host)) {
    throw new Error('IQFeed host must point at the local IQConnect client (localhost / 127.0.0.1)')
  }
  const port = Number(body?.port) || 9100
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid IQFeed port')
  }
  const command = (body?.command ?? '').trim()
  if (!HISTORICAL_COMMAND.test(command) || /[\r\n]/.test(command)) {
    throw new Error('Invalid IQFeed historical command')
  }
  const requestId = (body?.requestId ?? '').trim()
  if (!requestId || /[\r\n,]/.test(requestId)) {
    throw new Error('Invalid IQFeed request id')
  }
  return { host, port, command, requestId, timeoutMs: body?.timeoutMs }
}

export interface IqfeedStreamConfig {
  host: string
  port: number
  /** A full `BW` interval-bar watch command WITHOUT its CR/LF terminator. */
  command: string
  /** The watched symbol (parsed from `command`), used for the `BR` unwatch. */
  symbol: string
}

/** Validate + normalize an SSE stream request (host/port/`BW` command) from the
 *  query string. Throws a human-readable Error on bad input. */
export function normalizeIqfeedStream(query: Record<string, unknown>): IqfeedStreamConfig {
  const host = String(query.host ?? '').trim() || '127.0.0.1'
  if (!isLoopbackHost(host)) {
    throw new Error('IQFeed host must point at the local IQConnect client (localhost / 127.0.0.1)')
  }
  const port = Number(query.port) || 9400
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid IQFeed port')
  }
  const command = String(query.command ?? '').trim()
  if (!BAR_WATCH_COMMAND.test(command) || /[\r\n]/.test(command)) {
    throw new Error('Invalid IQFeed bar-watch command')
  }
  // `BW,SYMBOL,…` — the symbol is field 1; needed for the BR unwatch on close.
  const symbol = command.split(',')[1]?.trim() ?? ''
  if (!symbol) throw new Error('IQFeed bar-watch command is missing a symbol')
  return { host, port, command, symbol }
}

/**
 * Run one IQFeed Historical request over a short-lived TCP connection to the
 * local IQConnect Lookup port. Resolves to the data rows (each the CSV after the
 * stripped request-id prefix); rejects on an IQFeed `E,` error line, a connection
 * failure, or timeout. The socket is closed as soon as `!ENDMSG!` is seen.
 */
export function iqfeedLookup(req: IqfeedRequest): Promise<string[]> {
  const { host, port, command, requestId } = req
  const timeoutMs = req.timeoutMs ?? 15_000
  const prefix = `${requestId},`

  return new Promise<string[]>((resolve, reject) => {
    const rows: string[] = []
    let buffer = ''
    let settled = false

    const socket = createConnection({ host, port })
    socket.setEncoding('utf8')

    const finish = (err: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(rows)
    }

    const timer = setTimeout(
      () => finish(new Error('IQFeed request timed out — is IQConnect running and logged in?')),
      timeoutMs
    )

    socket.on('connect', () => {
      socket.write(`${command}\r\n`)
    })

    socket.on('data', (chunk: string) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const raw = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        // Strip the request-id prefix IQFeed echoes on every line of the response.
        const line = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
        if (!line) continue
        if (line.startsWith('!ENDMSG!')) return finish(null)
        if (line.startsWith('E,')) {
          const msg = line.slice(2).replace(/,+$/, '').trim() || 'IQFeed returned an error'
          return finish(new Error(msg === '!NO_DATA!' ? 'IQFeed has no data for this symbol' : msg))
        }
        // System messages (S,…) and anything else non-data are ignored.
        if (line.startsWith('S,')) continue
        rows.push(line.replace(/,+$/, ''))
      }
    })

    socket.on('error', (err: NodeJS.ErrnoException) => {
      const friendly =
        err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET' || err.code === 'EHOSTUNREACH'
          ? 'Could not reach IQFeed — start IQConnect and log in, then try again.'
          : err.message || 'IQFeed connection failed'
      finish(new Error(friendly))
    })

    socket.on('close', () => finish(null))
  })
}
