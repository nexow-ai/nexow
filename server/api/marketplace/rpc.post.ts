// A narrow Solana JSON-RPC proxy for the checkout dialog.
//
// Two reasons the browser doesn't call an RPC endpoint directly: public endpoints
// CORS-block and rate-limit browser origins, and whichever paid provider a
// deployment uses (with its key in the URL) must not ship in the client bundle.
//
// It is a proxy, not a gateway: only the handful of read methods building a
// transfer needs are allowed through, so this can never become a general-purpose
// way to spend someone else's RPC quota. Nothing here can move money — the wallet
// signs and submits the transaction itself.

import { solanaRpc, solanaSettings } from '../../utils/solana'

/** Read-only methods the payment flow calls. `sendTransaction` is absent on
 *  purpose: Phantom broadcasts, we never do. */
const ALLOWED = new Set([
  'getLatestBlockhash',
  'getAccountInfo',
  'getMultipleAccounts',
  'getTokenAccountBalance',
  'getBalance',
  'getMinimumBalanceForRentExemption',
  'getSignatureStatuses',
  'getFeeForMessage',
  'getEpochInfo',
  'getVersion'
])

interface Body {
  method?: string
  params?: unknown
  id?: unknown
  jsonrpc?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<Body>(event)
  const method = typeof body?.method === 'string' ? body.method : ''
  if (!ALLOWED.has(method)) {
    throw createError({ statusCode: 400, statusMessage: `Method not allowed: ${method || 'none'}` })
  }
  const params = Array.isArray(body?.params) ? body.params : []
  if (params.length > 8) {
    throw createError({ statusCode: 400, statusMessage: 'Too many parameters' })
  }

  const response = await solanaRpc(solanaSettings(event), method, params)
  // web3.js's Connection expects a full JSON-RPC envelope back, including the id it
  // sent, so echo the request's rather than inventing one.
  return { jsonrpc: '2.0', id: body?.id ?? 1, ...response }
})
