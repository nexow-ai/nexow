// The widget apps sweep. Fired every minute (the `* * * * *` entry in nuxt.config
// scheduledTasks, same trigger as bots:tick). Five chores, each isolated so one
// cannot abort the others:
//
//   1. Run due jobs — `widget_app_jobs` that are enabled, due, lease-free, and
//      whose deployment is active. Claimed one by one (plain-filter UPDATE, see
//      claimAppJob), executed through runJobNow, which settles everything.
//   2. Re-drive stuck deploys — rows left in `deploying` past their lease by a
//      Worker eviction mid-upload. Tried again through deployWidgetApp up to
//      MAX_ATTEMPTS, then marked failed so the author sees it.
//   3. Reap removed deployments — the script DELETE retried, then the row gone.
//   4. Retention — runs 30 d, signals 7 d, row tombstones 7 d.
//   5. Plan floors — an account whose plan no longer covers its deployments
//      has the newest extras paused (`pause_reason='plan'`) and its jobs clamped
//      to the plan's minimum cadence. Runs every PLAN_CHECK_MS, not every minute.
//
// Uses the service-role client (no request event here); the engine reads the
// Cloudflare env bag off `globalThis.__env__`, which is where Nitro's Cloudflare
// preset exposes bindings to a scheduled handler.

import { serviceRoleClient } from '../../utils/supabaseService'
import { flushWidgetActivity } from '../../utils/widgetActivity'
import { readAccountTier } from '../../utils/accountTier'
import { AI_DEPLOYMENT_QUOTAS, DEPLOYMENT_QUOTAS, widgetAppLimits } from '~/widgets/apps/plans'
import { appTable, engineDeployment, forgetDeployment, type DeploymentRow, type JobRow } from '../../utils/widgetApps/deployments'
import { widgetAppEngine } from '../../utils/widgetApps/engine'
import { deployWidgetApp } from '../../utils/widgetApps/deployService'
import { announceAppPause, claimAppJob, runJobNow } from '../../utils/widgetApps/jobRunner'

const BATCH = 25
const MAX_ATTEMPTS = 3
const SWEEP_BUDGET_MS = 150_000
/** A job whose claims keep dying is pushed forward at least this far. */
const STUCK_SKIP_FLOOR_MS = 10 * 60 * 1000

const RUNS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const SIGNALS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const ROW_TOMBSTONE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const REMOVED_RETENTION_MS = 24 * 60 * 60 * 1000

/** Plan floors are a slow-moving fact (a downgrade lands once a month); checking
 *  every deployer's tier every minute would be the sweep's biggest query for the
 *  least frequent event. Module state, so an isolate restart only runs it sooner. */
const PLAN_CHECK_MS = 10 * 60 * 1000
let lastPlanCheckAt = 0

export function __resetPlanCheck(): void {
  lastPlanCheckAt = 0
}

interface Summary {
  due: number
  ok: number
  failed: number
  raced: number
  stuck: number
  deferred?: number
  paused?: number
  redriven?: number
  reaped?: number
  planPaused?: number
  error?: string
}

function cloudflareEnv(): Record<string, unknown> | null {
  const env = (globalThis as { __env__?: Record<string, unknown> }).__env__
  return env ?? null
}

export default defineTask({
  meta: {
    name: 'widgets:apps',
    description: 'Run due widget app jobs'
  },
  async run() {
    const now = Date.now()
    const nowIso = new Date(now).toISOString()
    const summary: Summary = { due: 0, ok: 0, failed: 0, raced: 0, stuck: 0 }

    let supabase
    try {
      supabase = serviceRoleClient()
    } catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }
    const env = cloudflareEnv()
    const deployments = appTable<DeploymentRow>(supabase, 'widget_app_deployments')
    const jobs = appTable<JobRow>(supabase, 'widget_app_jobs')

    // ---- 1. Due jobs. -----------------------------------------------------------
    // The ISO timestamp is double-quoted: colons are reserved in PostgREST's or=
    // grammar. `.or()` is fine on a SELECT; the claim never uses it.
    const leaseFree = `lease_until.is.null,lease_until.lt."${nowIso}"`
    const { data: dueRows, error: dueError } = await jobs
      .select('*')
      .eq('enabled', true)
      .lte('next_run_at', nowIso)
      .or(leaseFree)
      .order('next_run_at', { ascending: true })
      .limit(BATCH)
    if (dueError) {
      if (dueError.code === '42703' || dueError.code === '42P01') {
        console.warn('[widgets:apps] schema is behind the code — apply migration 0166 (widget apps)')
      }
      summary.error = dueError.message
      return { result: summary }
    }
    const due = (dueRows ?? []) as JobRow[]
    summary.due = due.length

    const byDeployment = new Map<string, DeploymentRow>()
    if (due.length) {
      const ids = [...new Set(due.map((j) => j.deployment_id))]
      const { data: depRows } = await deployments.select('*').in('id', ids).eq('status', 'active').eq('enabled', true)
      for (const d of (depRows ?? []) as DeploymentRow[]) byDeployment.set(d.id, d)
    }

    const startedAt = Date.now()
    for (const job of due) {
      const deployment = byDeployment.get(job.deployment_id)
      // A job whose deployment is paused/failed/removed is not due work; it stays
      // where it is until the deployment is active again (resume re-enables).
      if (!deployment) continue
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }
      const attempts = await claimAppJob(supabase, job, { nowIso, requireDue: true })
      if (attempts === null) {
        summary.raced++
        continue
      }
      if (attempts > MAX_ATTEMPTS) {
        const skipMs = Math.max(job.interval_ms || 0, STUCK_SKIP_FLOOR_MS)
        await jobs
          .update({
            next_run_at: new Date(Date.now() + skipMs).toISOString(),
            attempts: 0,
            lease_until: null,
            last_status: 'error',
            last_error: 'run kept getting interrupted — skipped forward'
          })
          .eq('deployment_id', job.deployment_id)
          .eq('name', job.name)
        summary.stuck++
        continue
      }
      try {
        const result = await runJobNow({ supabase, env, deployment, job: { ...job, attempts }, now: Date.now() })
        if (result.status === 'ok') summary.ok++
        else summary.failed++
        if (result.autoPaused) summary.paused = (summary.paused ?? 0) + 1
      } catch (err) {
        // A DB error for one job must not abort the sweep; the lease expires and
        // the next sweep retries, bounded by MAX_ATTEMPTS.
        console.warn('[widgets:apps] job failed', job.deployment_id, job.name, err instanceof Error ? err.message : err)
        summary.failed++
      }
    }

    // ---- 2. Stuck deploys. ------------------------------------------------------
    try {
      const { data: stuckRows } = await deployments.select('*').eq('status', 'deploying').lt('lease_until', nowIso).limit(BATCH)
      for (const row of (stuckRows ?? []) as DeploymentRow[]) {
        if (Date.now() - startedAt > SWEEP_BUDGET_MS) break
        if (row.attempts > MAX_ATTEMPTS || !row.widget_id) {
          await deployments
            .update({ status: 'failed', status_error: 'deploy kept getting interrupted — try again', lease_until: null, updated_at: new Date().toISOString() })
            .eq('id', row.id)
            .eq('status', 'deploying')
          forgetDeployment(row.id)
          continue
        }
        try {
          // Nobody pressed a button for this one either, so it holds what the first attempt would.
          await deployWidgetApp({ holdRisky: true, supabase, env, userId: row.deployer_id, widgetId: row.widget_id, versionId: row.version_id })
          summary.redriven = (summary.redriven ?? 0) + 1
        } catch (err) {
          console.warn('[widgets:apps] re-drive failed', row.id, err instanceof Error ? err.message : err)
        }
      }
    } catch (err) {
      console.warn('[widgets:apps] stuck-deploy pass failed', err instanceof Error ? err.message : err)
    }

    // ---- 3. Reap removed deployments. ------------------------------------------
    try {
      const { data: removedRows } = await deployments
        .select('*')
        .eq('status', 'removed')
        .lt('updated_at', new Date(now - REMOVED_RETENTION_MS).toISOString())
        .limit(BATCH)
      const removed = (removedRows ?? []) as DeploymentRow[]
      if (removed.length) {
        const engine = widgetAppEngine(env)
        for (const row of removed) {
          try {
            await engine.remove(engineDeployment(row))
          } catch (err) {
            // Leave the row: the next sweep retries the DELETE. An orphan script
            // nobody can see is worse than a row that lingers.
            console.warn('[widgets:apps] script removal failed', row.id, err instanceof Error ? err.message : err)
            continue
          }
          await deployments.delete().eq('id', row.id).eq('status', 'removed')
          forgetDeployment(row.id)
          summary.reaped = (summary.reaped ?? 0) + 1
        }
      }
    } catch (err) {
      console.warn('[widgets:apps] reaper failed', err instanceof Error ? err.message : err)
    }

    // ---- 4. Retention (best-effort). --------------------------------------------
    await appTable(supabase, 'widget_app_runs').delete().lt('started_at', new Date(now - RUNS_RETENTION_MS).toISOString())
    await appTable(supabase, 'widget_app_signals').delete().lt('created_at', new Date(now - SIGNALS_RETENTION_MS).toISOString())
    await appTable(supabase, 'widget_app_rows').delete().eq('deleted', true).lt('updated_at', new Date(now - ROW_TOMBSTONE_RETENTION_MS).toISOString())

    // ---- 5. Plan floors. --------------------------------------------------------
    if (now - lastPlanCheckAt >= PLAN_CHECK_MS) {
      lastPlanCheckAt = now
      try {
        summary.planPaused = await enforcePlanFloors(supabase, deployments, jobs, now)
      } catch (err) {
        console.warn('[widgets:apps] plan floors failed', err instanceof Error ? err.message : err)
      }
      if (!summary.planPaused) delete summary.planPaused
    }

    if (summary.failed || summary.stuck || summary.deferred || summary.paused || summary.planPaused || summary.error) {
      console.warn('[widgets:apps]', JSON.stringify(summary))
    }
    // Activity rows the tick queued (Stats tab): a task has no waitUntil, so write them now.
    await flushWidgetActivity()
    return { result: summary }
  }
})

type DeploymentsTable = ReturnType<typeof appTable<DeploymentRow>>
type JobsTable = ReturnType<typeof appTable<JobRow>>

/**
 * Pause what a plan no longer covers. Only deployers who could possibly be over a
 * floor are looked at: those with more live rows than the free quota, or any row
 * snapshotted under a paid plan (a downgrade is the only way to be over a quota
 * one was under at deploy time). Newest extras are paused first: the author's
 * oldest apps are the ones their users depend on.
 */
async function enforcePlanFloors(
  supabase: ReturnType<typeof serviceRoleClient>,
  deployments: DeploymentsTable,
  jobs: JobsTable,
  now: number
): Promise<number> {
  const { data } = await deployments
    .select('id, deployer_id, status, created_at, plan_key, manifest, limits, slug')
    .in('status', ['active', 'paused', 'deploying', 'failed'])
  const rows = (data ?? []) as DeploymentRow[]
  const byDeployer = new Map<string, DeploymentRow[]>()
  for (const r of rows) {
    const list = byDeployer.get(r.deployer_id) ?? []
    list.push(r)
    byDeployer.set(r.deployer_id, list)
  }
  let paused = 0
  const nowIso = new Date(now).toISOString()
  for (const [deployerId, mine] of byDeployer) {
    const suspicious = mine.length > DEPLOYMENT_QUOTAS.free || mine.some((r) => r.plan_key && r.plan_key !== 'free')
    if (!suspicious) continue
    const tier = await readAccountTier(supabase, deployerId)
    const isAi = (r: DeploymentRow) => !!r.manifest?.permissions?.ai
    const live = mine.filter((r) => r.status === 'active').sort((a, b) => a.created_at.localeCompare(b.created_at))
    const toPause = new Set<string>()
    const over = mine.length - DEPLOYMENT_QUOTAS[tier]
    if (over > 0) for (const r of live.slice(-over)) toPause.add(r.id)
    const aiOver = mine.filter(isAi).length - AI_DEPLOYMENT_QUOTAS[tier]
    if (aiOver > 0) for (const r of live.filter(isAi).slice(-aiOver)) toPause.add(r.id)
    for (const id of toPause) {
      const row = mine.find((r) => r.id === id)!
      await deployments
        .update({ status: 'paused', pause_reason: 'plan', updated_at: nowIso })
        .eq('id', id)
        .eq('status', 'active')
      forgetDeployment(id)
      await announceAppPause(supabase, row, { reason: 'plan' })
      paused++
    }
    // The cadence floor: a job declared at 1m under sponsor runs at 15m under free.
    const minScheduleMs = widgetAppLimits(tier).minScheduleMs
    const needsClamp = mine.filter((r) => (r.limits?.minScheduleMs ?? 0) < minScheduleMs)
    if (needsClamp.length) {
      const ids = needsClamp.map((r) => r.id)
      await jobs.update({ interval_ms: minScheduleMs }).in('deployment_id', ids).lt('interval_ms', minScheduleMs)
      await deployments.update({ plan_key: tier, limits: widgetAppLimits(tier), updated_at: nowIso }).in('id', ids)
      for (const id of ids) forgetDeployment(id)
    }
  }
  return paused
}
