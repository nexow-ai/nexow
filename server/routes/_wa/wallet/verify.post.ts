// POST /_wa/wallet/verify — `ctx.wallet.verify({ paymentId, signature })`.
//
// The chain is the authority and the intent row is the expectation: the
// transaction must carry the intent's memo (`nexow:<paymentId>`), credit the
// intent's recipient with at least its amount in this cluster's USDC mint, and
// not have settled anything before. The same signature can verify exactly one
// intent — a second intent presenting it is rejected 'replay' and the row records
// that, so a backend cannot be talked into unlocking twice for one transfer.
//
// Outcomes are results, not errors: `{ status: 'verified' | 'rejected' | 'pending', reason? }`.
// A chain lookup that fails (RPC down) leaves the row pending and reports it, so
// the backend can retry; a definite "no" is recorded as rejected.

import { defineEventHandler } from 'h3'
import { solanaSettings, verifyUsdcPayment } from '../../../utils/solana'
import { appTable } from '../../../utils/widgetApps/deployments'
import { USDC_BASE, type PaymentRow } from '../../../utils/widgetApps/payments'
import { WaRefusal, defineWaRoute } from '../../../utils/widgetApps/waAuth'

const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/
/** The intent id is looked up scoped to the deployment, so its shape only needs
 *  to be bounded, not uuid-shaped. */
const PAYMENT_ID_MAX_CHARS = 64

export type VerifyOutcome = { status: 'verified'; slot: number | null } | { status: 'rejected'; reason: string } | { status: 'pending'; reason: string }

export default defineEventHandler(defineWaRoute('wallet/verify', async ({ body, deployment, supabase }, event): Promise<VerifyOutcome> => {
  const proof = body.proof && typeof body.proof === 'object' && !Array.isArray(body.proof) ? (body.proof as Record<string, unknown>) : {}
  const paymentId = typeof proof.paymentId === 'string' ? proof.paymentId : ''
  const signature = typeof proof.signature === 'string' ? proof.signature.trim() : ''
  if (!paymentId || paymentId.length > PAYMENT_ID_MAX_CHARS) throw new WaRefusal(200, 'paymentId must be an intent id', 'badRequest')
  if (!SIGNATURE_RE.test(signature)) throw new WaRefusal(200, 'signature must be a Solana transaction signature', 'badRequest')

  const payments = () => appTable<PaymentRow>(supabase, 'widget_app_payments')
  const { data: intentRow, error } = await payments()
    .select('id, deployment_id, payer_id, to_wallet, amount_base, signature, slot, status, reason, verified_at')
    .eq('id', paymentId)
    .eq('deployment_id', deployment.id)
    .maybeSingle()
  if (error) throw new WaRefusal(200, `payment lookup failed: ${error.message}`, 'dbError')
  if (!intentRow) throw new WaRefusal(200, `no payment intent "${paymentId}" for this app`, 'notFound')
  const intent = intentRow as PaymentRow

  // Idempotent re-verification of the same proof; a different signature against a
  // settled intent is a second payment nobody asked for.
  if (intent.status === 'verified') {
    return intent.signature === signature ? { status: 'verified', slot: intent.slot } : { status: 'rejected', reason: 'alreadyVerified' }
  }
  if (intent.status === 'rejected' && intent.reason === 'replay') return { status: 'rejected', reason: 'replay' }

  const reject = async (reason: string): Promise<VerifyOutcome> => {
    await payments().update({ status: 'rejected', reason }).eq('id', paymentId).eq('status', 'pending')
    return { status: 'rejected', reason }
  }

  // One signature settles one intent. Checked before the chain so a replay never
  // costs an RPC call, and enforced again by the unique index on write.
  const { data: used } = await payments().select('id').eq('signature', signature).neq('id', paymentId).limit(1)
  if (Array.isArray(used) && used.length) return reject('replay')

  let verdict: Awaited<ReturnType<typeof verifyUsdcPayment>>
  try {
    verdict = await verifyUsdcPayment(solanaSettings(event), {
      signature,
      orderId: paymentId,
      sellerWallet: intent.to_wallet,
      amount: (intent.amount_base / USDC_BASE).toFixed(6)
    })
  } catch (err) {
    return { status: 'pending', reason: `chain lookup failed: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (!verdict.ok) return reject(verdict.reason)

  const { error: writeError } = await payments()
    .update({ status: 'verified', signature, slot: verdict.slot, reason: null, verified_at: new Date().toISOString() })
    .eq('id', paymentId)
    .eq('status', 'pending')
  if (writeError) {
    // 23505 = the unique signature index: another intent claimed it between our
    // read and this write.
    if ((writeError as { code?: string }).code === '23505') return reject('replay')
    throw new WaRefusal(200, `payment update failed: ${writeError.message}`, 'dbError')
  }
  return { status: 'verified', slot: verdict.slot }
}))
