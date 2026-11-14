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
//
// It is also SIGNED IN ONLY, which it did not use to be. The original reasoning was
// that checkout runs before an account exists, and that is no longer true of any
// path that reaches here: the single caller is `buildTransferForLink`
// (app/marketplace/solana.ts), a transaction builder that needs an order id for the
// memo, and orders come from `create_marketplace_order` — SECURITY DEFINER, keyed on
// auth.uid(). So nothing legitimate was ever anonymous, while the `market` per-IP
// budget (120/min) is per IP and therefore not a budget at all against a caller with
// more than one. Requiring a session puts a cost on the quota rather than a speed
// limit. Deliberately NOT gated on entitlement or on owning the order: this reads
// public chain state, and a buyer must be able to check a balance before an order
// exists.

import { requestUserId } from '../../utils/requestUser'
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
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to reach the chain' })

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
  // sent, so echo the request's rather than inventing one. The caller's id goes LAST:
  // the upstream reply carries the id WE sent it (a number), and spreading it over the
  // caller's string broke every read with "Expected the value to satisfy a union of
  // `type | type`" (the DAO join's memo proof, and checkout's balance checks).
  return { ...response, jsonrpc: '2.0', id: body?.id ?? 1 }
})
