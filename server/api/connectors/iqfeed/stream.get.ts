// IQFeed (DTN) live streaming-bar bridge — the streaming counterpart to the
// request/response historical proxy (../iqfeed.post.ts).
//
// IQFeed's interval-bar feed lives on a raw TCP socket on the user's own machine
// (the "Derivative Data" port, default 9400). A browser can't hold that socket, so
// the client opens this Server-Sent Events stream; we hold the TCP socket
// server-side, send the client's `BW` interval-bar watch, and forward each bar
// line (BH/BC/BU) to the browser as an SSE message. When the browser disconnects
// we issue the matching `BR` unwatch and close the socket.
//
// As with the historical proxy, the host is restricted to loopback and the
// command to a `BW` watch (see server/utils/iqfeed.ts) — this can't be pointed at
// arbitrary internal services. System (`S,…`) lines are dropped; everything else
// (bar lines, `n,` invalid-symbol) is forwarded for the client adapter to parse.

import { createConnection } from 'node:net'
import { normalizeIqfeedStream, type IqfeedStreamConfig } from '../../../utils/iqfeed'

export default defineEventHandler((event) => {
  let cfg: IqfeedStreamConfig
  try {
    cfg = normalizeIqfeedStream(getQuery(event) as Record<string, unknown>)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: err instanceof Error ? err.message : 'Invalid IQFeed stream request' })
  }

  const stream = createEventStream(event)
  const socket = createConnection({ host: cfg.host, port: cfg.port })
  socket.setEncoding('utf8')
  let buffer = ''
  let closed = false

  const shutdown = () => {
    if (closed) return
    closed = true
    // Politely unwatch so IQFeed stops the feed for this symbol, then drop the
    // socket. Best-effort — the socket may already be gone.
    try {
      socket.write(`BR,${cfg.symbol}\r\n`)
    } catch {
      /* socket already closed */
    }
    socket.destroy()
  }

  socket.on('connect', () => {
    socket.write('S,SET PROTOCOL,6.2\r\n')
    socket.write(`${cfg.command}\r\n`)
  })

  socket.on('data', (chunk: string) => {
    buffer += chunk
    let nl: number
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, '')
      buffer = buffer.slice(nl + 1)
      if (!line || line.startsWith('S,')) continue // drop empty + system lines
      void stream.push(line).catch(() => shutdown())
    }
  })

  socket.on('error', (err: NodeJS.ErrnoException) => {
    const msg =
      err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET' || err.code === 'EHOSTUNREACH'
        ? 'Could not reach IQFeed — start IQConnect and log in, then try again.'
        : err.message || 'IQFeed stream failed'
    void stream.push({ event: 'iqerror', data: msg }).catch(() => {})
    void stream.close()
  })

  // When IQFeed drops the socket, end the SSE stream; the browser's EventSource
  // reconnects and we re-establish the watch on a fresh socket.
  socket.on('close', () => {
    void stream.close()
  })

  // Browser navigated away / unsubscribed → tear the socket down.
  stream.onClosed(shutdown)

  return stream.send()
})
