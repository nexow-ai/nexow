// Glue between the step function and the world: the real providers, the real
// ledger, the lease — and the two ways a step gets run.
//
//   runPhoneStep   claim → one step → release. What the sweep and /sync call.
//   runPhoneSteps  the same, up to N times under a deadline. What the create and
//                  power routes call inline so dev/staging (no cron) still moves.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { chargeFlatCredits, refundFlatCredits } from '../billing/credits'
import { withDeadline } from '../withDeadline'
import { backoffMs } from '~/bots/health'
import { advancePhone, PhoneLeaseLost, phoneHasWork, type PhoneDeps, type PhoneUsageDoc } from './advance'
import { PHONE_ONLINE_STATUSES } from './access'
import { claimPhone, releasePhone, type PhoneDb, type PhoneRow } from './claim'
import type { PhonesConfig } from './config'
import { genymotionClient } from './genymotion'
import { twilioClient } from './twilio'

/** Wall clock one step may take. Well under the lease (60 s). */
export const PHONE_STEP_DEADLINE_MS = 20_000

export const PHONES_DOC_ORIGIN = 'server:phones'

async function writeUsageDoc(db: SupabaseClient<Database>, userId: string, doc: PhoneUsageDoc): Promise<void> {
  const { error } = await db.from('user_docs').upsert(
    {
      user_id: userId,
      collection: 'usage',
      doc_id: doc.id,
      data: doc as unknown as Database['public']['Tables']['user_docs']['Insert']['data'],
      deleted: false,
      // A non-tab origin: every device's replicator sees a foreign change and pulls.
      origin: PHONES_DOC_ORIGIN
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) console.warn('[phones] usage doc write failed', error.message)
}

/** The production dependency set. Tests build their own `PhoneDeps`. */
export function phoneDeps(db: PhoneDb, config: PhonesConfig): PhoneDeps {
  return {
    twilio: config.twilio ? twilioClient(config.twilio) : null,
    geny: genymotionClient(config.genymotion.apiToken),
    config,
    charge: (userId, input) => chargeFlatCredits(db, userId, input),
    refund: (userId, input) => refundFlatCredits(db, userId, input),
    writeUsageDoc: (userId, doc) => writeUsageDoc(db, userId, doc),
    onlineCount: async () => {
      const { count, error } = await db.from('phones').select('id', { count: 'exact', head: true }).in('status', PHONE_ONLINE_STATUSES)
      // Unreadable: don't block a start on it — the provider's own cap still holds.
      return error ? 0 : (count ?? 0)
    },
    now: () => Date.now()
  }
}

/** Backoff for a step that THREW (a provider outage, a ledger hiccup): 30 s
 *  doubling to 10 min, so a failing row is neither hot-looped nor forgotten. */
const THROW_BACKOFF_BASE_MS = 30_000
const THROW_BACKOFF_CAP_MS = 10 * 60 * 1000

/** Record a step that threw on the row itself — status unchanged, the message in
 *  `error`, the retry pushed back — so the owner SEES why it is stuck and the
 *  drivers stop retrying it every few seconds. */
async function recordStepFailure(db: PhoneDb, row: PhoneRow, lease: string, err: unknown): Promise<void> {
  const attempts = (row.attempts ?? 0) + 1
  const delay = Math.min(backoffMs(THROW_BACKOFF_BASE_MS, attempts), THROW_BACKOFF_CAP_MS)
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 500)
  await db
    .from('phones')
    .update({ attempts, error: message, next_run_at: new Date(Date.now() + delay).toISOString() })
    .eq('id', row.id)
    .eq('lease_until', lease)
}

export type StepResult =
  | { kind: 'advanced'; row: PhoneRow | null }
  | { kind: 'busy'; row: PhoneRow }
  | { kind: 'idle'; row: PhoneRow }

/**
 * Claim `row`, run one step, release. `requireDue` (the sweep) only claims rows
 * whose next_run_at has arrived; a client sync runs regardless.
 */
export async function runPhoneStep(
  db: PhoneDb,
  row: PhoneRow,
  deps: PhoneDeps,
  route: string,
  opts: { requireDue?: boolean } = {}
): Promise<StepResult> {
  if (!opts.requireDue && !phoneHasWork(row, deps.now())) return { kind: 'idle', row }
  const nowIso = new Date().toISOString()
  const lease = await claimPhone(db, row, { nowIso, requireDue: opts.requireDue })
  if (!lease) return { kind: 'busy', row }
  const claimed: PhoneRow = { ...row, lease_until: lease }
  const step = advancePhone(db, claimed, lease, deps, route)
  let settled = false
  void step.then(
    () => { settled = true },
    () => { settled = true }
  )
  try {
    const { row: next } = await withDeadline(step, PHONE_STEP_DEADLINE_MS, 'phone step timed out')
    return { kind: 'advanced', row: next ? { ...next, lease_until: null } : null }
  } catch (err) {
    if (err instanceof PhoneLeaseLost) return { kind: 'busy', row }
    // A step still running past the deadline keeps the lease until it expires: a
    // provider call in flight must not race a second driver starting it again.
    if (settled) await recordStepFailure(db, claimed, lease, err).catch(() => {})
    throw err
  } finally {
    if (settled) await releasePhone(db, row.id, lease)
  }
}

/** Run up to `steps` steps back to back, stopping early when the row goes idle,
 *  disappears, or the wall-clock budget is spent. Returns the latest row. */
export async function runPhoneSteps(
  db: PhoneDb,
  row: PhoneRow,
  deps: PhoneDeps,
  route: string,
  opts: { steps: number; budgetMs: number }
): Promise<PhoneRow | null> {
  const started = Date.now()
  let current: PhoneRow | null = row
  for (let i = 0; i < opts.steps && current; i++) {
    if (Date.now() - started > opts.budgetMs) break
    let result: StepResult
    try {
      result = await runPhoneStep(db, current, deps, route)
    } catch (err) {
      // A failed inline step is not a failed request: the row keeps its state and
      // the next sync/sweep retries. Log and hand back what we have.
      console.warn('[phones] inline step failed', current.id, err instanceof Error ? err.message : err)
      break
    }
    if (result.kind !== 'advanced') break
    current = result.row
  }
  return current
}

/** Re-read a row the caller owns. */
export async function loadOwnedPhone(db: PhoneDb, userId: string, id: string): Promise<PhoneRow | null> {
  const { data, error } = await db.from('phones').select('*').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not read the phone' })
  return (data as PhoneRow | null) ?? null
}
