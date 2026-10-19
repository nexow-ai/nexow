// Release every phone an account owns — the step account deletion runs between
// cancelling billing and erasing data, because a Twilio number and a Genymotion
// image are PAID resources the row cascade cannot touch. Idempotent: rows already
// deleting continue from wherever they were; a retry resumes.

import { phonesTableMissing, type PhoneDb, type PhoneRow } from './claim'
import type { PhonesConfig } from './config'
import { phoneDeps, runPhoneSteps } from './runner'

/**
 * Mark every phone deleting (no save — the account is leaving) and run teardown
 * steps until they are gone or `budgetMs` is spent. Returns how many remain; the
 * caller treats a non-zero answer as "try again".
 */
export async function teardownAccountPhones(db: PhoneDb, userId: string, config: PhonesConfig | null, budgetMs = 25_000): Promise<number> {
  const { data, error } = await db.from('phones').select('*').eq('user_id', userId)
  // No table, no phones: deleting an account must not wait on a migration.
  if (phonesTableMissing(error)) return 0
  if (error) throw new Error(`phones read: ${error.message}`)
  const rows = (data ?? []) as PhoneRow[]
  if (!rows.length) return 0
  // Phones exist but the deployment can no longer reach the providers: refuse
  // rather than orphan a number that keeps billing.
  if (!config) throw new Error('phones exist but phones are not configured on this deployment')

  const { error: markError } = await db
    .from('phones')
    .update({ status: 'deleting', power: 'off', phase: null, attempts: 0, error: null, next_run_at: new Date().toISOString() })
    .eq('user_id', userId)
    .neq('status', 'deleting')
  if (markError) throw new Error(`phones mark: ${markError.message}`)

  const deps = phoneDeps(db, config)
  const started = Date.now()
  let remaining = 0
  for (const row of rows) {
    const left = budgetMs - (Date.now() - started)
    if (left <= 0) {
      remaining++
      continue
    }
    const after = await runPhoneSteps(db, { ...row, status: 'deleting', power: 'off' }, deps, '/api/account/delete', {
      steps: 6,
      budgetMs: left
    })
    if (after) remaining++
  }
  return remaining
}
