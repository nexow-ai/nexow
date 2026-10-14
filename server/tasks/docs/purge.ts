// Daily purge of old user_docs tombstones (see 0162_purge_user_doc_tombstones.sql for what
// they are, why they pile up, and why 30 days is safe). Fired by a Cloudflare Cron Trigger
// declared in wrangler.jsonc; Nitro's scheduledTasks wires this task to the Worker's
// scheduled() handler, keyed on the cron expression.
//
// Batched: each RPC deletes at most BATCH rows so it never holds a long lock, and the task
// loops until a call comes back short or MAX_BATCHES is reached. A backlog (the first run on
// an account like the 62k-tombstone one) is therefore worked off over a few nights instead
// of in one scheduled invocation that could run out of time. It never throws out of the
// scheduled invocation — a failure is reported in the result and retried tomorrow.

import { serviceRoleClient } from '../../utils/supabaseService'

/** Tombstones older than this are dead weight. The SQL function enforces a 7-day floor. */
export const TOMBSTONE_RETENTION = '30 days'
const BATCH = 5_000
/** Upper bound per invocation, so a huge backlog cannot run a scheduled invocation out of time. */
const MAX_BATCHES = 20

export default defineTask({
  meta: {
    name: 'docs:purge',
    description: 'Delete user_docs tombstones older than the retention window'
  },
  async run() {
    const summary: { purged: number; batches?: number; more?: boolean; error?: string } = { purged: 0 }

    let db
    try {
      db = serviceRoleClient()
    } catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }

    let batches = 0
    try {
      while (batches < MAX_BATCHES) {
        const { data, error } = await db.rpc('purge_user_doc_tombstones', {
          p_older_than: TOMBSTONE_RETENTION,
          p_limit: BATCH
        })
        if (error) throw new Error(error.message)
        batches += 1
        const n = data ?? 0
        summary.purged += n
        if (n < BATCH) break
      }
      summary.more = batches >= MAX_BATCHES
    } catch (err) {
      summary.error = (err as Error).message
    }
    summary.batches = batches
    return { result: summary }
  }
})
