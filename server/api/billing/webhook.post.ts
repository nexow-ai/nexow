// The Stripe webhook — the only inbound path that grants paid credits, so it is
// money-critical and hardened accordingly:
//
//   1. Raw body + async SubtleCrypto signature verification (Workers-safe). An
//      unverified / tampered event is rejected with 400 and never processed.
//   2. Idempotency via the stripe_events table: an event id we've already recorded is
//      skipped. As a second line, every mutation is itself idempotent (reset_plan_credits
//      keyed on the invoice id; account-state writes are last-writer-wins), so even a
//      duplicate that slips the dedupe can't double-grant.
//   3. On a handler error the dedupe marker is rolled back and we return 500, so Stripe
//      retries the delivery.
//
// This route is intentionally OUTSIDE the per-IP rate limiter (Stripe egress IPs) — see
// guardScope() in server/utils/requestGuards.ts, which returns null for it.

import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { Database } from '~/types/database.types'
import {
  getStripe,
  subtleCryptoProvider,
  stripeEnv,
  planForPriceId,
  subscriptionPeriodEnd,
  subscriptionPriceId,
  invoiceSubscriptionId,
  customerId,
  unixToIso
} from '../../utils/billing/stripe'
import { planCredits, type PlanKey } from '~/billing/plans'
import { resolveMarginPct } from '~/billing/pricing'
import { fulfillCreditPurchase, resolvePurchaseCredits } from '../../utils/billing/purchase'

type Db = SupabaseClient<Database>

export default defineEventHandler(async (event) => {
  const secret = stripeEnv(event, 'STRIPE_WEBHOOK_SECRET')
  if (!secret) throw createError({ statusCode: 503, statusMessage: 'Billing is not configured' })

  const sig = getRequestHeader(event, 'stripe-signature')
  if (!sig) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  // MUST be the raw bytes exactly as Stripe sent them — a parsed/re-serialised body
  // would fail verification.
  const raw = await readRawBody(event, 'utf8')
  if (!raw) throw createError({ statusCode: 400, statusMessage: 'Missing body' })

  const stripe = getStripe(event)
  let evt: Stripe.Event
  try {
    evt = await stripe.webhooks.constructEventAsync(raw, sig, secret, undefined, subtleCryptoProvider())
  } catch {
    // Bad signature / tampered body → reject. Never process an unverified event.
    throw createError({ statusCode: 400, statusMessage: 'Invalid signature' })
  }

  const db = serviceRoleClient()

  // Idempotency: claim the event id. An empty result means it was already recorded, so
  // we've handled (or are handling) it — skip.
  const { data: fresh, error: dedupeErr } = await db
    .from('stripe_events')
    .upsert({ id: evt.id, type: evt.type }, { onConflict: 'id', ignoreDuplicates: true })
    .select('id')
  if (dedupeErr) {
    // Can't guarantee we won't double-process → 500 so Stripe retries after we recover.
    throw createError({ statusCode: 500, statusMessage: 'dedupe failed' })
  }
  if (!fresh || fresh.length === 0) {
    return { received: true, duplicate: true }
  }

  try {
    await handleEvent(event, db, stripe, evt)
    await db.from('stripe_events').update({ processed_at: new Date().toISOString() }).eq('id', evt.id)
  } catch (err) {
    // Undo the claim so Stripe's retry re-runs the (idempotent) handler.
    console.error('[stripe] handler failed', evt.type, err)
    await db.from('stripe_events').delete().eq('id', evt.id)
    throw createError({ statusCode: 500, statusMessage: 'handler error' })
  }

  return { received: true }
})

async function handleEvent(event: Parameters<typeof getStripe>[0], db: Db, stripe: Stripe, evt: Stripe.Event) {
  switch (evt.type) {
    // Checkout completed. Two shapes share this event:
    //   mode:'payment'      → a one-time credit-pack purchase → grant now (idempotent
    //                         on the session id) + record the transaction.
    //   mode:'subscription' → record customer + plan/status only; the first invoice.paid
    //                         (fires immediately) does the credit grant.
    case 'checkout.session.completed': {
      const s = evt.data.object as Stripe.Checkout.Session
      const userId = s.client_reference_id
      if (!userId) return
      if (await accountGone(db, userId)) return

      if (s.mode === 'payment') {
        if (s.payment_status !== 'paid') {
          // Async method (bank debit, etc.) still clearing — do NOT fulfill yet. The
          // checkout.session.async_payment_succeeded event grants it when it settles.
          console.warn('[stripe] credit purchase pending async payment', s.id, s.payment_status)
          break
        }
        await fulfillPaymentSession(db, s, userId)
        break
      }

      let plan: PlanKey = 'free'
      let status: string | null = null
      let periodEnd: string | null = null
      let cancelAt = false
      const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id
      if (subId) {
        const sub = await stripe.subscriptions.retrieve(subId)
        plan = planForPriceId(event, subscriptionPriceId(sub)) ?? 'free'
        status = sub.status
        periodEnd = unixToIso(subscriptionPeriodEnd(sub))
        cancelAt = sub.cancel_at_period_end
      }
      await updateAccount(db, userId, {
        stripe_customer_id: customerId(s) ?? undefined,
        plan_key: plan,
        subscription_status: status,
        current_period_end: periodEnd,
        cancel_at_period_end: cancelAt
      })
      break
    }

    // A delayed/async payment method (bank debit, etc.) cleared AFTER checkout — the
    // checkout.session.completed above returned without granting (payment_status wasn't
    // 'paid'). Fulfill the pack now, idempotent on the session id. Subscriptions are
    // granted by invoice.paid, so act only on one-time payment sessions.
    case 'checkout.session.async_payment_succeeded': {
      const s = evt.data.object as Stripe.Checkout.Session
      const userId = s.client_reference_id
      if (!userId || s.mode !== 'payment') break
      if (await accountGone(db, userId)) break
      await fulfillPaymentSession(db, s, userId)
      break
    }

    // The recurring (and first) credit grant. Idempotent on the invoice id.
    case 'invoice.paid': {
      const inv = evt.data.object as Stripe.Invoice
      const subId = invoiceSubscriptionId(inv)
      if (!subId) return
      const sub = await stripe.subscriptions.retrieve(subId)
      const userId = await resolveUser(db, sub, customerId(inv) ?? customerId(sub))
      if (!userId) {
        console.warn('[stripe] invoice.paid: no user for invoice', inv.id)
        return
      }
      if (await accountGone(db, userId)) return
      const plan = planForPriceId(event, subscriptionPriceId(sub))
      if (!plan) {
        console.warn('[stripe] invoice.paid: unrecognised price on invoice', inv.id)
        return
      }
      const periodEnd = unixToIso(subscriptionPeriodEnd(sub))
      // Credits are derived from the plan's fixed USD price at the deployment's margin, so
      // a provider price rise (or a margin change) reprices the grant with no code change.
      const margin = resolveMarginPct(useRuntimeConfig(event).public.creditMarginPct)
      const planAmount = planCredits(plan, margin)
      const { error } = await db.rpc('reset_plan_credits', {
        p_user_id: userId,
        p_amount: planAmount,
        p_expires_at: periodEnd,
        p_idempotency_key: inv.id ?? sub.id,
        p_stripe_ref: inv.id ?? undefined
      })
      if (error) throw new Error(`reset_plan_credits: ${error.message}`)
      await updateAccount(db, userId, {
        plan_key: plan,
        subscription_status: sub.status,
        current_period_end: periodEnd,
        cancel_at_period_end: sub.cancel_at_period_end
      })
      const invUrl = (inv as unknown as { hosted_invoice_url?: string | null }).hosted_invoice_url ?? null
      const paid = (inv as unknown as { amount_paid?: number }).amount_paid ?? 0
      if (inv.id) {
        await recordTransaction(db, {
          id: inv.id,
          user_id: userId,
          kind: 'subscription',
          amount_cents: paid,
          currency: inv.currency ?? 'usd',
          credits: planAmount,
          description: `${plan} plan`,
          plan_key: plan,
          invoice_url: invUrl,
          stripe_ref: subId
        })
      }
      break
    }

    // Upgrade / downgrade / renewal state / cancel-at-period-end toggles.
    case 'customer.subscription.updated': {
      const sub = evt.data.object as Stripe.Subscription
      const userId = await resolveUser(db, sub, customerId(sub))
      if (!userId) return
      await updateAccount(db, userId, {
        plan_key: planForPriceId(event, subscriptionPriceId(sub)) ?? undefined,
        subscription_status: sub.status,
        current_period_end: unixToIso(subscriptionPeriodEnd(sub)),
        cancel_at_period_end: sub.cancel_at_period_end
      })
      break
    }

    // Subscription fully ended → back to free. Plan lots expire on their own at period
    // end; signup + purchased lots persist.
    case 'customer.subscription.deleted': {
      const sub = evt.data.object as Stripe.Subscription
      const userId = await resolveUser(db, sub, customerId(sub))
      if (!userId) return
      await updateAccount(db, userId, {
        plan_key: 'free',
        subscription_status: 'canceled',
        cancel_at_period_end: false
      })
      break
    }

    // Payment failed → mark past_due. Already-granted credits stand until they expire;
    // the hard-stop-at-zero balance guard prevents any overspend regardless.
    case 'invoice.payment_failed': {
      const inv = evt.data.object as Stripe.Invoice
      const userId = await resolveUserByCustomer(db, customerId(inv))
      if (!userId) return
      await updateAccount(db, userId, { subscription_status: 'past_due' })
      break
    }

    default:
      break // ignore everything else
  }
}

/** Grant a paid one-time credit-pack session (idempotent on the session id via
 *  fulfillCreditPurchase) + store the customer id. Shared by the synchronous
 *  checkout.session.completed[paid] path and the async_payment_succeeded path. */
async function fulfillPaymentSession(db: Db, s: Stripe.Checkout.Session, userId: string) {
  const packId = s.metadata?.pack_id ?? ''
  if (!resolvePurchaseCredits(packId, s.metadata?.credits)) {
    console.warn('[stripe] credit purchase with no credits', s.id, { packId })
    return
  }
  await fulfillCreditPurchase(db, s)
  // Store the customer id if this was the user's first-ever Stripe interaction.
  const cust = customerId(s)
  if (cust) await updateAccount(db, userId, { stripe_customer_id: cust })
}

/** Insert a billing-history row, idempotent on the Stripe object id (re-delivery →
 *  no-op). Never blocks the money path — a history write is best-effort and logged. */
type TxInsert = Database['public']['Tables']['billing_transactions']['Insert']

async function recordTransaction(db: Db, row: Omit<TxInsert, 'status' | 'created_at'>) {
  const { error } = await db
    .from('billing_transactions')
    .upsert({ ...row, status: 'paid' }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) console.warn('[stripe] billing_transactions insert failed', row.id, error.message)
}

/** Update billing STATE only (never balance/held — those move solely through the
 *  ledger RPCs). Drops undefined keys so a partial patch never nulls a live field. */
type AccountUpdate = Database['public']['Tables']['credit_accounts']['Update']

async function updateAccount(db: Db, userId: string, patch: Partial<AccountUpdate>) {
  const clean: Record<string, unknown> = { ...patch, updated_at: new Date().toISOString() }
  for (const k of Object.keys(clean)) if (clean[k] === undefined) delete clean[k]
  const { error } = await db.from('credit_accounts').update(clean as AccountUpdate).eq('user_id', userId)
  if (error) throw new Error(`account update: ${error.message}`)
}

/**
 * True when the user this event names has deleted their account
 * (/api/account/delete). Every account has a credit_accounts row from signup
 * (0018), and it cascades away with the auth user — so no row means no account.
 *
 * Deletion cancels the subscriptions and deletes the customer first, but an
 * event already in flight (a renewal paid a second before, a late async
 * settlement) can still arrive. Granting it would hit the ledger's foreign key,
 * answer 500, and have Stripe retry it for days; there is nobody left to credit,
 * so it is acknowledged and logged instead. An unreadable row is NOT "gone":
 * the normal path runs and fails loudly if it must.
 */
async function accountGone(db: Db, userId: string): Promise<boolean> {
  const { data, error } = await db.from('credit_accounts').select('user_id').eq('user_id', userId).maybeSingle()
  if (error || data) return false
  console.warn('[stripe] event for a deleted account acknowledged without effect')
  return true
}

/** Map a subscription to our user: prefer the metadata we stamped at checkout, else
 *  look the customer up on credit_accounts. */
async function resolveUser(db: Db, sub: Stripe.Subscription, cust: string | null): Promise<string | null> {
  const metaUser = sub.metadata?.user_id
  if (metaUser) return metaUser
  return resolveUserByCustomer(db, cust)
}

async function resolveUserByCustomer(db: Db, cust: string | null): Promise<string | null> {
  if (!cust) return null
  const { data } = await db.from('credit_accounts').select('user_id').eq('stripe_customer_id', cust).maybeSingle()
  return data?.user_id ?? null
}
