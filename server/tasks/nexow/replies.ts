// The @nexow reply sweep. Fired every minute by the shared Cloudflare Cron Trigger
// (wrangler.jsonc; Nitro's scheduledTasks maps '* * * * *' to every per-minute task),
// so no new cron is spent on it.
//
// It runs the jobs no client kicked, or whose kick died: 'queued', or 'running' past
// its lease. Claims are optimistic per-job UPDATEs (server/utils/nexowReplies.ts
// claimNexowJob), so an overlapping sweep or a live kick never double-runs a job —
// and post_nexow_reply writes at most one comment per job even if two did. Five jobs
// run concurrently, each boxed at 60 s, well under the 90 s lease.
//
// Housekeeping: settled rows are deleted after seven days. The replies themselves are
// ordinary comments and stay.

import { serviceRoleClient } from '../../utils/supabaseService'
import {
  NEXOW_REPLY_BATCH,
  NEXOW_REPLY_RETENTION_MS,
  NEXOW_REPLY_SWEEP_TIMEOUT_MS,
  claimNexowJob,
  defaultModelCall,
  markNexowJob,
  nexowRepliesEnabled,
  runClaimedNexowJob,
  type NexowJob
} from '../../utils/nexowReplies'

function apiKey(): string | undefined {
  try {
    const config = useRuntimeConfig() as { anthropicApiKey?: string }
    if (config.anthropicApiKey) return config.anthropicApiKey
  } catch {
    // outside Nitro (tests)
  }
  return process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || undefined
}

export default defineTask({
  meta: {
    name: 'nexow:replies',
    description: 'Answer @nexow mentions the client did not kick (or whose kick died)'
  },
  async run() {
    const summary: { due: number; done: number; failed: number; requeued: number; disabled?: number; error?: string } = {
      due: 0,
      done: 0,
      failed: 0,
      requeued: 0
    }
    let db
    try {
      db = serviceRoleClient()
    } catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }

    const nowIso = new Date().toISOString()
    const { data, error } = await db
      .from('nexow_replies')
      .select('*')
      .or(`status.eq.queued,and(status.eq.running,lease_until.lt."${nowIso}")`)
      .order('created_at', { ascending: true })
      .limit(NEXOW_REPLY_BATCH)
    if (error) {
      summary.error = error.message
      return { result: summary }
    }
    const rows = (data ?? []) as unknown as NexowJob[]
    summary.due = rows.length

    const key = apiKey()
    if (rows.length && (!nexowRepliesEnabled() || !key)) {
      // Switched off (or no key): say so on each job rather than leave every reader
      // watching "Nexow is writing…" forever. The requester can retry later.
      for (const row of rows) await markNexowJob(db, row.id, { status: 'error', error_code: 'unavailable' })
      summary.disabled = rows.length
    } else if (rows.length) {
      const claimed: NexowJob[] = []
      for (const row of rows) {
        const job = await claimNexowJob(db, row, nowIso)
        if (job) claimed.push(job)
      }
      const deps = { call: defaultModelCall(key!) }
      const results = await Promise.allSettled(
        claimed.map((job) => runClaimedNexowJob(db, job, { timeoutMs: NEXOW_REPLY_SWEEP_TIMEOUT_MS, deps, requeueOnTimeout: false }))
      )
      for (const r of results) {
        const v = r.status === 'fulfilled' ? r.value : 'error'
        if (v === 'requeued') summary.requeued++
        else if (v === 'error') summary.failed++
        else summary.done++
      }
    }

    await db
      .from('nexow_replies')
      .delete()
      .in('status', ['done', 'error', 'skipped'])
      .lt('updated_at', new Date(Date.now() - NEXOW_REPLY_RETENTION_MS).toISOString())

    return { result: summary }
  }
})
