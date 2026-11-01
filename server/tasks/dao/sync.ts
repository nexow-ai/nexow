// The DAO sync sweep (server/utils/dao/sync.ts): mirror live proposals from chain,
// finalize and execute the ones whose windows closed, apply off-chain effects,
// refund proposal deposits, and keep members' soulbound voting power in step with
// their reputation.
//
// Rides the EXISTING */5 cron (wrangler.jsonc) rather than a trigger of its own.
// Production is the only environment with cron triggers; dev/stg rely on the
// per-proposal refresh endpoint instead. A no-op when the DAO is not configured or
// another isolate holds the sync lease.

import { serviceRoleClient } from '../../utils/supabaseService'
import { daoSettings } from '../../utils/dao/settings'
import { isMissingTable } from '../../utils/dao/db'
import { runDaoSync } from '../../utils/dao/sync'

export default defineTask({
  meta: {
    name: 'dao:sync',
    description: 'Mirror DAO proposals from chain, finalize/execute/apply effects, sync member voting power'
  },
  async run(): Promise<{ result: unknown }> {
    const settings = daoSettings()
    if (!settings.enabled) return { result: { skipped: 'disabled' } }
    const db = serviceRoleClient()
    try {
      const report = await runDaoSync(db, settings)
      return { result: report }
    } catch (err) {
      if (isMissingTable(err as { code?: string; message?: string })) return { result: { skipped: 'not_migrated' } }
      console.error('[dao] sync failed', err)
      return { result: { error: String((err as Error).message ?? err) } }
    }
  }
})
