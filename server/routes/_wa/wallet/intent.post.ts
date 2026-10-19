// POST /_wa/wallet/intent — `ctx.wallet.createIntent({ amountUsdc, to?, payerId? })`.
//
// A payment intent is the server-side half of a USDC payment to the app: the row
// fixes the recipient and amount BEFORE the payer signs, so verification later
// compares the chain against what the backend asked for, never against what the
// client claims it paid. The recipient defaults to the manifest's
// permissions.wallet.receive — the address the reviewer saw — and an override must
// still be a well-formed Solana address.
//
// Memo contract: the payer's transfer must carry `nexow:<paymentId>` (the shape
// verifyUsdcPayment's memoMatchesOrder expects, with the intent id as the order id).
// The result spells the memo out so the backend can hand it straight to the
// frontend's proposeTransfer.

import { defineEventHandler } from 'h3'
import { SOLANA_ADDRESS_RE } from '~/widgets/apps/manifest'
import { orderMemo } from '~/marketplace/usdc'
import { appTable } from '../../../utils/widgetApps/deployments'
import { INTENT_MAX_USDC, USDC_BASE, type PaymentInsert } from '../../../utils/widgetApps/payments'
import { WaRefusal, defineWaRoute } from '../../../utils/widgetApps/waAuth'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(defineWaRoute('wallet/intent', async ({ body, deployment, manifest, payload, supabase }) => {
  const intent = body.intent && typeof body.intent === 'object' && !Array.isArray(body.intent) ? (body.intent as Record<string, unknown>) : {}
  const amount = Number(intent.amountUsdc)
  if (!Number.isFinite(amount) || amount <= 0 || amount > INTENT_MAX_USDC) {
    throw new WaRefusal(200, `amountUsdc must be a number between 0 and ${INTENT_MAX_USDC}`, 'badRequest')
  }
  const amountBase = Math.round(amount * USDC_BASE)
  if (amountBase <= 0) throw new WaRefusal(200, 'amountUsdc is below one base unit (0.000001)', 'badRequest')

  const receive = manifest.permissions?.wallet?.receive ?? ''
  const to = typeof intent.to === 'string' && intent.to ? intent.to : receive
  if (!SOLANA_ADDRESS_RE.test(to)) throw new WaRefusal(200, 'to must be a Solana address', 'badRequest')

  let payerId: string | null = payload.c
  if (intent.payerId !== undefined && intent.payerId !== null) {
    if (typeof intent.payerId !== 'string' || !UUID_RE.test(intent.payerId)) throw new WaRefusal(200, 'payerId must be a user uuid', 'badRequest')
    payerId = intent.payerId
  }

  const { data, error } = await appTable<PaymentInsert & { id: string }>(supabase, 'widget_app_payments')
    .insert({ deployment_id: deployment.id, payer_id: payerId, to_wallet: to, amount_base: amountBase, status: 'pending' })
    .select('id')
    .single()
  if (error || !data) throw new WaRefusal(200, `payment intent failed: ${error?.message ?? 'no row'}`, 'dbError')
  const paymentId = String((data as { id: string }).id)
  return { paymentId, to, amountUsdc: amountBase / USDC_BASE, memo: orderMemo(paymentId) }
}))
