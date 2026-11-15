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
import { appRpc, appTable, invokeDeployment, recordRun, runStatusOf } from '../../../utils/widgetApps/deployments'
import type { InvocationRole } from '../../../utils/widgetApps/invocationToken'
import { USDC_BASE, type PaymentRow } from '../../../utils/widgetApps/payments'
import { WaRefusal, defineWaRoute } from '../../../utils/widgetApps/waAuth'
import { activityInvocationDetails, flushWidgetActivity, logWidgetActivity } from '../../../utils/widgetActivity'

const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/
/** The intent id is looked up scoped to the deployment, so its shape only needs
 *  to be bounded, not uuid-shaped. */
const PAYMENT_ID_MAX_CHARS = 64

export type VerifyOutcome = { status: 'verified'; slot: number | null } | { status: 'rejected'; reason: string } | { status: 'pending'; reason: string }

/** The lifecycle event a backend may declare to be told a payment settled. */
export const PAYMENT_VERIFIED_EVENT = 'payment.verified'
/** Invocation depth past which no further event is fired: an event handler that
 *  verifies yet another payment is fine, a chain of them is not. */
const MAX_EVENT_DEPTH = 2

export default defineEventHandler(defineWaRoute('wallet/verify', async ({ body, deployment, manifest, payload, supabase }, event): Promise<VerifyOutcome> => {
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

  const verifiedAt = new Date().toISOString()
  const { data: settled, error: writeError } = await payments()
    .update({ status: 'verified', signature, slot: verdict.slot, reason: null, verified_at: verifiedAt })
    .eq('id', paymentId)
    .eq('status', 'pending')
    .select('id')
  if (writeError) {
    // 23505 = the unique signature index: another intent claimed it between our
    // read and this write.
    if ((writeError as { code?: string }).code === '23505') return reject('replay')
    throw new WaRefusal(200, `payment update failed: ${writeError.message}`, 'dbError')
  }

  // `payment.verified` fires on the pending → verified TRANSITION only — the
  // conditional update above is the lock, so a racing second verify that also
  // reached the chain updates nothing and fires nothing. It runs AFTER this reply
  // (waitUntil): the handler that called verify is still waiting on us, and making
  // it wait on a second invocation of its own Worker would spend its deadline on
  // somebody else's work.
  const transitioned = Array.isArray(settled) && settled.length > 0
  if (transitioned && (manifest.events ?? []).includes(PAYMENT_VERIFIED_EVENT) && payload.b.depth < MAX_EVENT_DEPTH) {
    const fire = firePaymentVerified({
      supabase,
      env: (event.context.cloudflare?.env ?? null) as Record<string, unknown> | null,
      deployment,
      depth: payload.b.depth + 1,
      payment: { paymentId, signature, slot: verdict.slot, amountUsdc: intent.amount_base / USDC_BASE, to: intent.to_wallet, payerId: intent.payer_id, verifiedAt }
    })
    if (typeof event.waitUntil === 'function') event.waitUntil(fire)
    else void fire
  }
  return { status: 'verified', slot: verdict.slot }
}))


/** Run the backend's `payment.verified` handler and record it like any event run.
 *  Never throws: a failing handler is the app's run log, not this route's error. */
export async function firePaymentVerified(i: {
  supabase: Parameters<typeof invokeDeployment>[0]['supabase']
  env: Record<string, unknown> | null
  deployment: Parameters<typeof invokeDeployment>[0]['deployment']
  depth: number
  payment: { paymentId: string; signature: string; slot: number | null; amountUsdc: number; to: string; payerId: string | null; verifiedAt: string }
}): Promise<void> {
  try {
    // The payer is the caller the handler sees in ctx.auth, with their standing in
    // THIS app — so "grant the payer access" reads the right person without the
    // handler having to trust an id in the event body.
    let role: InvocationRole = 'anon'
    if (i.payment.payerId) {
      const { data } = await appRpc(i.supabase, 'widget_app_role', { p_deployment: i.deployment.id, p_viewer: i.payment.payerId })
      role = data === 'owner' || data === 'admin' || data === 'member' || data === 'user' ? data : 'user'
    }
    const startedAt = new Date().toISOString()
    const { envelope, durationMs, token } = await invokeDeployment({
      supabase: i.supabase,
      env: i.env,
      deployment: i.deployment,
      kind: 'event',
      name: PAYMENT_VERIFIED_EVENT,
      trigger: 'event',
      caller: { id: i.payment.payerId, role },
      input: i.payment,
      budget: { depth: i.depth }
    })
    logWidgetActivity({
      userId: i.deployment.deployer_id,
      widgetId: i.deployment.widget_id,
      lineageId: i.deployment.lineage_id,
      deploymentId: i.deployment.id,
      invocationId: token.j,
      category: 'backend',
      kind: 'event',
      name: PAYMENT_VERIFIED_EVENT,
      status: runStatusOf(envelope),
      durationMs,
      waCalls: envelope.usage.waCalls,
      caller: { id: i.payment.payerId, role },
      summary: envelope.ok ? `${i.payment.amountUsdc} USDC` : envelope.error?.message ?? 'error',
      details: activityInvocationDetails(null, envelope, { amountUsdc: i.payment.amountUsdc, paymentId: i.payment.paymentId })
    })
    await recordRun(i.supabase, {
      id: token.j,
      deployment_id: i.deployment.id,
      deployer_id: i.deployment.deployer_id,
      trigger: 'event',
      name: PAYMENT_VERIFIED_EVENT,
      status: runStatusOf(envelope),
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      duration_ms: durationMs,
      wa_calls: envelope.usage.waCalls,
      logs: envelope.logs,
      error: envelope.ok ? null : envelope.error?.message ?? 'error',
      caller_id: i.payment.payerId
    })
  } catch (err) {
    console.warn('[widget-apps] payment.verified event failed', i.deployment.id, err instanceof Error ? err.message : err)
  }
  // Already inside the request's waitUntil: write the activity row before it ends.
  await flushWidgetActivity()
}
