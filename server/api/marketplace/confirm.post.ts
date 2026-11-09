// Settle a marketplace order against the chain.
//
// The buyer's browser reports "I sent signature X for order Y". That claim unlocks
// nothing on its own: this route reads the order server-side (so the amount and the
// payee are ours, not the client's), asks a Solana RPC what the transaction actually
// did, and only then marks the order paid — which is what
// marketplace_has_asset_access reads, and therefore what lets the install RPC hand
// over the payload.
//
// Idempotent and poll-safe. A transaction that hasn't confirmed yet comes back as
// `pending` so the client can call again; an order already settled returns `paid`
// without touching the chain. Replay is blocked by the unique index on
// tx_signature: one signature can pay for exactly one order, so a buyer cannot
// present the same transfer for a second asset.

import { requestUserId } from '../../utils/requestUser'
import { readEventEnv } from '../../utils/runtimeEnv'
import { serviceRoleClient } from '../../utils/supabaseService'
import { solanaSettings, verifyUsdcPayment } from '../../utils/solana'

interface Body {
  orderId?: string
  signature?: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE58_SIG = /^[1-9A-HJ-NP-Za-km-z]{64,120}$/

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to complete a purchase' })

  const body = await readBody<Body>(event)
  const orderId = (body?.orderId ?? '').trim()
  const signature = (body?.signature ?? '').trim()
  if (!UUID.test(orderId)) throw createError({ statusCode: 400, statusMessage: 'Missing order id' })
  if (!BASE58_SIG.test(signature)) {
    throw createError({ statusCode: 400, statusMessage: 'Missing transaction signature' })
  }

  const db = serviceRoleClient()
  const { data: order, error } = await db
    .from('marketplace_orders')
    .select('id, buyer_id, asset_id, status, amount_usdc, seller_wallet, tx_signature')
    .eq('id', orderId)
    .maybeSingle()

  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the order' })
  if (!order) throw createError({ statusCode: 404, statusMessage: 'Unknown order' })
  if (order.buyer_id !== userId) {
    throw createError({ statusCode: 403, statusMessage: 'That order belongs to someone else' })
  }
  // Already settled — including by an earlier poll of this same request.
  if (order.status === 'paid') {
    return { status: 'paid' as const, assetId: order.asset_id, signature: order.tx_signature }
  }
  if (order.status === 'failed') {
    throw createError({ statusCode: 409, statusMessage: 'That order was already closed' })
  }

  // DEVNET USDC IS FREE FROM A FAUCET. Orders carry no cluster, and every environment
  // shares one database, so a `paid` row settled here would unlock the asset on
  // production too. Only a deployment with its own database may opt in.
  const settings = solanaSettings(event)
  if (settings.cluster !== 'mainnet-beta' && readEventEnv(event, 'NEXOW_MARKET_ALLOW_DEVNET') !== '1') {
    return { status: 'rejected' as const, reason: 'testNetwork' as const }
  }

  // THE SPLIT COMES FROM THE DATABASE. These rows were written by
  // create_marketplace_order when the buyer was quoted, and they are the only account
  // of who was owed what; taking any part of it from the request body would let a buyer
  // describe their own payment as complete. A read failure is fatal for the same
  // reason — settling without knowing the royalty legs would silently verify a payment
  // against the seller alone.
  const { data: payouts, error: payoutError } = await db
    .from('marketplace_order_payouts')
    .select('kind, recipient_wallet, amount_usdc')
    .eq('order_id', orderId)

  if (payoutError) {
    console.error('[marketplace] could not read the payout split', orderId, payoutError)
    throw createError({ statusCode: 500, statusMessage: 'Could not read the order' })
  }

  // Every leg that is not the seller's is checked like a royalty: an upstream author's
  // share, or the DAO treasury's fee (0180). A payment that skips the treasury leg did
  // not pay what it was quoted.
  const royalties = (payouts ?? [])
    .filter((p) => p.kind === 'royalty' || p.kind === 'dao')
    .map((p) => ({ wallet: p.recipient_wallet, amount: p.amount_usdc as unknown as string }))

  // The seller's own leg. Orders quoted before royalties existed have no payout rows at
  // all, and for those the seller is owed the whole amount — which is exactly what the
  // order row already says.
  const sellerLeg = (payouts ?? []).find((p) => p.kind === 'seller')

  const verdict = await verifyUsdcPayment(settings, {
    signature,
    orderId,
    sellerWallet: order.seller_wallet,
    amount: (sellerLeg?.amount_usdc ?? order.amount_usdc) as unknown as string,
    royalties
  })

  if (!verdict.ok) {
    // "Not on chain yet" is the normal case right after signing — a confirmation
    // takes a second or two — so it stays PENDING and the client polls. Everything
    // else is a real mismatch the buyer needs to see.
    if (verdict.reason === 'notFound') {
      return { status: 'pending' as const, reason: verdict.reason }
    }
    return { status: 'rejected' as const, reason: verdict.reason }
  }

  // Settle. `expired` is accepted alongside `pending`: the money is on the chain,
  // and refusing to deliver because a one-hour window lapsed mid-payment would be
  // taking it for nothing.
  const { data: settled, error: settleError } = await db
    .from('marketplace_orders')
    .update({ status: 'paid', tx_signature: signature, paid_at: new Date().toISOString() })
    .eq('id', orderId)
    .in('status', ['pending', 'expired'])
    .select('id, asset_id')
    .maybeSingle()

  if (settleError) {
    // 23505 = the unique index on tx_signature: this transfer already paid for a
    // different order, so it cannot pay for this one too.
    if ((settleError as { code?: string }).code === '23505') {
      return { status: 'rejected' as const, reason: 'signatureUsed' as const }
    }
    console.error('[marketplace] settle failed', orderId, settleError)
    throw createError({ statusCode: 500, statusMessage: 'Could not record the payment' })
  }
  if (!settled) {
    // Another poll of this request won the race and settled it first.
    return { status: 'paid' as const, assetId: order.asset_id, signature }
  }

  return { status: 'paid' as const, assetId: settled.asset_id, signature }
})
