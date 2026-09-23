// The credit reconciliation sweep. Fired every ~5 minutes by a Cloudflare Cron
// Trigger (declared in wrangler.jsonc; Nitro's scheduledTasks wires this task to the
// Worker's scheduled() handler, keyed on the cron expression). Three jobs, each the
// backstop for a way the real-time path can leave the ledger inconsistent:
//
//   1. release_stale_holds — finish holds whose route crashed. A hold past its TTL
//      WITH a recorded pending_actual is settled from pending_* (the generation
//      completed; only the DB finalize was lost — we still collect), one WITHOUT is
//      released (never completed → refund). This is the money-leak closure: a completed
//      generation is never silently refunded, and a crashed one never holds credits
//      forever. TTL (300s) >> CODEGEN_TIMEOUT_MS (120s), so a live generation's hold is
//      never expired out from under it.
//   2. expire_lots — zero the remaining on lots past expires_at (plan credits at period
//      end) and decrement the account balance, so use-it-or-lose-it actually bites.
//   3. Invariant check — balance must equal Σ active-lot.remaining and held must equal
//      Σ active-hold.amount. A mismatch flags denormalisation drift (a bug / partial
//      write); logged loudly for investigation. It never mutates — corrective action is
//      a human decision.
//
// Uses the service-role client (no request event here). Each job is isolated so one
// failure can't abort the others.

import { serviceRoleClient } from '../../utils/supabaseService'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type Db = SupabaseClient<Database>

// Bounded fetch for the global invariant sums. Fine at foundation scale; swap for a
// SQL-side aggregate (a SECURITY DEFINER reconcile function) when row counts outgrow it.
const INVARIANT_CAP = 20_000

export default defineTask({
  meta: {
    name: 'billing:sweep',
    description: 'Reconcile credit holds + lots (finish crashed holds, expire lots, check invariant)'
  },
  async run() {
    const summary: {
      holdsResolved?: number
      lotsExpired?: number
      invariant?: Awaited<ReturnType<typeof checkInvariant>>
      errors?: string[]
    } = {}
    const errors: string[] = []

    let db
    try {
      db = serviceRoleClient()
    }
    catch (err) {
      return {
        result: {
          errors: [err instanceof Error ? err.message : String(err)]
        }
      }
    }

    // 1. Finish crashed holds (settle-from-pending or release). Money-leak closure.
    try {
      const { data, error } = await db.rpc('release_stale_holds', {})
      if (error) throw new Error(error.message)
      summary.holdsResolved = data ?? 0
    } catch (err) {
      errors.push(`release_stale_holds: ${(err as Error).message}`)
    }

    // 2. Expire lapsed lots (plan credits past period end).
    try {
      const { data, error } = await db.rpc('expire_lots', {})
      if (error) throw new Error(error.message)
      summary.lotsExpired = data ?? 0
    } catch (err) {
      errors.push(`expire_lots: ${(err as Error).message}`)
    }

    // 3. Invariant / drift check (read-only).
    try {
      summary.invariant = await checkInvariant(db)
    } catch (err) {
      errors.push(`invariant: ${(err as Error).message}`)
    }

    if (errors.length) summary.errors = errors
    return { result: summary }
  }
})

/** Global conservation check: total balance == total active-lot remaining, and total
 *  held == total active-hold amount. Bounded sample; logs drift, never mutates. */
async function checkInvariant(db: Db) {
  const [acc, lots, holds] = await Promise.all([
    db.from('credit_accounts').select('balance, held').limit(INVARIANT_CAP),
    db.from('credit_lots').select('remaining').gt('remaining', 0).limit(INVARIANT_CAP),
    db.from('credit_holds').select('amount').eq('status', 'active').limit(INVARIANT_CAP)
  ])
  const sum = (rows: { data: Record<string, unknown>[] | null }, k: string) =>
    (rows.data ?? []).reduce((a, r) => a + Number(r[k] ?? 0), 0)

  const balance = sum(acc, 'balance')
  const held = sum(acc, 'held')
  const lotRemaining = sum(lots, 'remaining')
  const holdAmount = sum(holds, 'amount')
  const balanceDrift = balance - lotRemaining
  const heldDrift = held - holdAmount
  // If any table hit the cap the sums are partial and the drift numbers aren't
  // trustworthy — flag rather than cry wolf.
  const capped =
    (acc.data?.length ?? 0) >= INVARIANT_CAP ||
    (lots.data?.length ?? 0) >= INVARIANT_CAP ||
    (holds.data?.length ?? 0) >= INVARIANT_CAP

  if (!capped && (balanceDrift !== 0 || heldDrift !== 0)) {
    console.warn('[billing:sweep] INVARIANT DRIFT', {
      balance,
      lotRemaining,
      balanceDrift,
      held,
      holdAmount,
      heldDrift
    })
  }

  return { balance, held, lotRemaining, holdAmount, balanceDrift, heldDrift, capped }
}
