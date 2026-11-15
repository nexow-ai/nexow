// Daily housekeeping for tables that only ever grow, fired by a Cloudflare Cron Trigger
// declared in wrangler.jsonc (Nitro's scheduledTasks wires this task to the Worker's
// scheduled() handler, keyed on the cron expression). Three independent jobs:
//
//   1. user_docs tombstones older than 30 days (migration 0162 explains what they are, why
//      they pile up, and why 30 days is safe).
//   2. anonymous performance samples older than 90 days (migration 0163).
//   3. anonymous error reports older than 30 days (migration 0200).
//   4. widget activity (migration 0206): per-event detail older than 30 days, minute totals older
//      than 8 days, hour totals older than 180 days (the SQL function owns the last two).
//   5. the cloud browsers of deleted widgets (migration 0214): a widget whose head has been a
//      tombstone for a week loses its Browserbase context — its saved sign-ins — and its row
//      (server/utils/webBrowserMemory.ts). Runs FIRST: the tombstone purge below is what
//      erases the evidence it goes by.
//
// Each job is batched — an RPC deletes at most BATCH rows, so it never holds a long lock — and
// loops until a call comes back short or MAX_BATCHES is reached. A backlog (the first run on an
// account like the 62k-tombstone one) is therefore worked off over a few nights instead of in
// one scheduled invocation that could run out of time. Jobs are isolated: one failing never
// costs the other, and nothing throws out of the scheduled invocation — a failure is reported
// in the result and retried tomorrow.

import { serviceRoleClient } from '../../utils/supabaseService'
import { forgetDeletedWidgetBrowsers } from '../../utils/webBrowserMemory'

/** Tombstones older than this are dead weight. The SQL function enforces a 7-day floor. */
export const TOMBSTONE_RETENTION = '30 days'
/** A performance sample is only useful while it can be compared with its neighbours. */
export const PERF_SAMPLE_RETENTION = '90 days'
/** An error report is for fixing the build it came from; builds move weekly. */
export const ERROR_EVENT_RETENTION = '30 days'
/** A widget's per-event activity detail (Stats tab). Its chart totals live longer, in the SQL. */
export const WIDGET_ACTIVITY_RETENTION = '30 days'

const BATCH = 5_000
const PERF_BATCH = 10_000
const ERROR_BATCH = 10_000
const ACTIVITY_BATCH = 10_000
/** Upper bound per job per invocation, so a huge backlog cannot run a scheduled invocation out of time. */
const MAX_BATCHES = 20

interface JobSummary { purged: number; batches?: number; more?: boolean; error?: string }

type Db = ReturnType<typeof serviceRoleClient>

async function drain(
  db: Db,
  fn: 'purge_user_doc_tombstones' | 'purge_old_perf_samples' | 'purge_old_error_events' | 'purge_old_widget_activity',
  olderThan: string,
  batch: number
): Promise<JobSummary> {
  const summary: JobSummary = { purged: 0 }
  let batches = 0
  try {
    while (batches < MAX_BATCHES) {
      const { data, error } = await db.rpc(fn, { p_older_than: olderThan, p_limit: batch })
      if (error) throw new Error(error.message)
      batches += 1
      const n = data ?? 0
      summary.purged += n
      if (n < batch) break
    }
    summary.more = batches >= MAX_BATCHES
  } catch (err) {
    summary.error = (err as Error).message
  }
  summary.batches = batches
  return summary
}

export default defineTask({
  meta: {
    name: 'docs:purge',
    description: 'Delete old user_docs tombstones, anonymous performance samples, anonymous error reports, old widget activity and the cloud browsers of deleted widgets'
  },
  async run() {
    let db: Db
    try {
      db = serviceRoleClient()
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      return { result: { purged: 0, error, perfSamples: { purged: 0, error }, errorEvents: { purged: 0, error }, widgetActivity: { purged: 0, error }, webBrowsers: { checked: 0, forgotten: 0, contextsDeleted: 0, retried: 0, error } } }
    }

    // Before the tombstone purge, which removes the evidence this one needs. Until 0214 is
    // applied it reports the missing table in its own field and costs the other jobs nothing.
    const webBrowsers = await forgetDeletedWidgetBrowsers({ db })

    // Top-level fields keep the tombstone job's original shape (purged/batches/more/error).
    const tombstones = await drain(db, 'purge_user_doc_tombstones', TOMBSTONE_RETENTION, BATCH)
    const perfSamples = await drain(db, 'purge_old_perf_samples', PERF_SAMPLE_RETENTION, PERF_BATCH)
    // Until 0200 is applied this reports PGRST202 (no such function) in its own field and costs the
    // other jobs nothing.
    const errorEvents = await drain(db, 'purge_old_error_events', ERROR_EVENT_RETENTION, ERROR_BATCH)
    // Until 0206 is applied this reports PGRST202 in its own field, like errorEvents above.
    const widgetActivity = await drain(db, 'purge_old_widget_activity', WIDGET_ACTIVITY_RETENTION, ACTIVITY_BATCH)
    return { result: { ...tombstones, perfSamples, errorEvents, widgetActivity, webBrowsers } }
  }
})
