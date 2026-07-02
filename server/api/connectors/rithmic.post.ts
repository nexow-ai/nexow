// Rithmic R | Protocol proxy. Unlike the REST venues, Rithmic has no HTTP API at
// all — it's Protocol Buffers over a TLS WebSocket, split across "plants" (history /
// ticker / order / pnl), each needing its own login + heartbeat. The browser can't
// reasonably hold that protobuf + session state (and whether the production gateway
// accepts an arbitrary web Origin is unverified), so the client forwards a small
// JSON `{ op, ...creds, ...params }` here and this route speaks the wire protocol
// server-side via server/utils/rithmic.ts, returning normalized JSON.
//
// The username/password transit this route (like a signed Kraken call) but are never
// persisted. The gateway URL is locked to *.rithmic.com in normalizeGateway, so this
// can't be turned into an SSRF gadget. Failures become a thrown createError so every
// caller gets a rejected promise, matching the other connector proxies.

import { runRithmic, type RithmicOp, type RithmicRequest } from '../../utils/rithmic'

const OPS: RithmicOp[] = ['validate', 'history', 'frontMonth', 'accounts', 'positions', 'account', 'order', 'exit']

export default defineEventHandler(async (event) => {
  const body = await readBody<RithmicRequest>(event)
  const op = body?.op
  if (!op || !OPS.includes(op)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported Rithmic op: ${String(op)}` })
  }

  try {
    return await runRithmic(body)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Rithmic request failed'
    // Bad input (missing creds / gateway) is the caller's fault (400); an
    // unreachable gateway or rejected login is an upstream failure (502).
    const isInput = /required|invalid|must be|under rithmic\.com|unsupported/i.test(message)
    throw createError({ statusCode: isInput ? 400 : 502, statusMessage: message })
  }
})
