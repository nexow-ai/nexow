// Run one scheduled job of a deployed widget app and settle its row — the shared
// step behind the sweep (server/tasks/widgets/apps.ts) and the workbench's "Run
// now" (server/api/widgets/apps/runJob.post.ts).
//
// Mirrors server/utils/botRunner.ts because the failure policy is the same one:
// a job claims a lease so exactly one runner executes it even when a slow sweep
// overlaps the next minute's cron; every run is recorded (jobs persist ALWAYS —
// unlike api calls, nobody is watching a cron fire); a failing streak backs off
// and finally pauses BOTH the job and its deployment, and says so through a
// `widget_app_signals` row the alert inbox reads.
//
// Claims use PLAIN filters: PostgREST answers an `or=` logic tree on UPDATE with
// 42703 (the widgets:build trap), so the SELECT's branch of "lease absent or
// expired" is re-asserted as the exact filter it matched.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { nextRunDelayMs, scheduleJitterMs, shouldAutoPause } from '~/widgets/apps/health'
import type { WidgetAppEngine } from './engine'
import {
  appTable,
  forgetDeployment,
  invokeDeployment,
  recordRun,
  runStatusOf,
  type DeploymentRow,
  type InvocationEnvelope,
  type JobRow,
  type RunStatus
} from './deployments'
import { bumpAppUsage } from './usage'
import { agentOfJob } from '~/widgets/apps/manifest'
import { announceToOwner, widgetNoticeUrl } from '../notices'
import { activityInvocationDetails, logDeploymentLifecycle, logWidgetActivity } from '../widgetActivity'

type Db = SupabaseClient<Database>

/** A claim outlasts the longest legal job (60 s) plus its settle writes. */
export const JOB_LEASE_MS = 90_000

/** `widget_app_signals` — what a backend (or the host, about a backend) tells the
 *  deployer's inbox and widgets. */
export interface SignalInsert {
  deployment_id: string
  user_id: string
  topic: string
  payload: Record<string, unknown>
  delivery: 'notify' | 'bus'
}

/**
 * Take the lease on one job. The sweep passes `requireDue` so a job the author
 * disabled or that already advanced between the SELECT and here is not claimed;
 * "Run now" skips it — a paused job is exactly what a user wants to test.
 *
 * @returns the post-claim attempt count, or null when the claim was lost.
 */
export async function claimAppJob(
  supabase: Db,
  job: Pick<JobRow, 'deployment_id' | 'name' | 'lease_until' | 'attempts'>,
  opts: { nowIso: string; requireDue?: boolean }
): Promise<number | null> {
  let query = appTable<JobRow>(supabase, 'widget_app_jobs')
    .update({
      attempts: (job.attempts ?? 0) + 1,
      lease_until: new Date(Date.now() + JOB_LEASE_MS).toISOString()
    })
    .eq('deployment_id', job.deployment_id)
    .eq('name', job.name)
  if (opts.requireDue) query = query.eq('enabled', true).lte('next_run_at', opts.nowIso)
  const { data, error } = await (
    job.lease_until === null ? query.is('lease_until', null) : query.lt('lease_until', opts.nowIso)
  ).select('name, attempts')
  if (error || !data?.length) return null
  return (data as Pick<JobRow, 'attempts'>[])[0]!.attempts
}

/** Hand a claimed job back without running it. */
export async function releaseAppJob(supabase: Db, job: Pick<JobRow, 'deployment_id' | 'name'>): Promise<void> {
  await appTable<JobRow>(supabase, 'widget_app_jobs')
    .update({ lease_until: null })
    .eq('deployment_id', job.deployment_id)
    .eq('name', job.name)
}

export interface JobRunResult {
  status: RunStatus
  durationMs: number
  logs: InvocationEnvelope['logs']
  error: string | null
  /** Consecutive failed runs after this one (0 on success). */
  consecutiveFailures: number
  /** True when this run's failure tripped the auto-pause. */
  autoPaused: boolean
}

export interface RunJobNowInput {
  supabase: Db
  /** The request ("Run now"), so the activity row rides its waitUntil. The sweep has none
   *  and flushes the activity queue at the end of its tick instead. */
  event?: H3Event | null
  env?: Record<string, unknown> | null
  deployment: DeploymentRow
  job: JobRow
  now?: number
  engine?: WidgetAppEngine
  rand?: () => number
}

/**
 * Invoke `job.name` on the deployment and persist everything: the run row, the
 * job's schedule pointer + streak, the deployment's last-run bookkeeping, and —
 * past the failure cap — the pause plus its announcement. Never throws for what
 * the backend did (the envelope already folds that into `ok: false`); a database
 * error propagates so the caller can log it and let the lease expire.
 */
export async function runJobNow(i: RunJobNowInput): Promise<JobRunResult> {
  const now = i.now ?? Date.now()
  const startedAt = new Date(now).toISOString()
  const rand = i.rand ?? Math.random

  const { envelope, durationMs, token } = await invokeDeployment({
    supabase: i.supabase,
    env: i.env ?? null,
    deployment: i.deployment,
    kind: 'job',
    name: i.job.name,
    trigger: 'job',
    caller: { id: null, role: 'owner' },
    engine: i.engine
  })
  const finishedAt = new Date().toISOString()
  const status = runStatusOf(envelope)
  const failed = status !== 'ok'
  const error = failed ? envelope.error?.message ?? 'error' : null

  logWidgetActivity({
    userId: i.deployment.deployer_id,
    widgetId: i.deployment.widget_id,
    lineageId: i.deployment.lineage_id,
    deploymentId: i.deployment.id,
    invocationId: token.j,
    category: 'backend',
    kind: 'job',
    name: i.job.name,
    status,
    durationMs,
    waCalls: envelope.usage.waCalls,
    caller: { role: 'owner' },
    summary: error,
    details: activityInvocationDetails(null, envelope, { manual: !!i.event })
  }, { event: i.event })

  await recordRun(i.supabase, {
    id: token.j,
    deployment_id: i.deployment.id,
    deployer_id: i.deployment.deployer_id,
    trigger: 'job',
    name: i.job.name,
    status,
    started_at: startedAt,
    finished_at: finishedAt,
    duration_ms: durationMs,
    wa_calls: envelope.usage.waCalls,
    logs: envelope.logs,
    error,
    caller_id: null
  })

  // Backoff then pause — see app/widgets/apps/health.ts. `job.enabled` gates the
  // pause: "Run now" on an already-paused job is how a user TESTS a fix, and a
  // failed test must not re-announce a pause they already know about.
  const consecutiveFailures = failed ? (i.job.consecutive_failures ?? 0) + 1 : 0
  const autoPaused = failed && i.job.enabled && shouldAutoPause(consecutiveFailures)
  const interval = i.job.interval_ms > 0 ? i.job.interval_ms : null
  const delay = failed
    ? nextRunDelayMs({ intervalMs: interval, status: 'error', consecutiveFailures }, rand)
    : (interval ?? 60 * 60_000) + scheduleJitterMs(interval ?? 60 * 60_000, rand)
  const nextRunAt = new Date(now + delay).toISOString()
  const logs = autoPaused
    ? [...envelope.logs, { level: 'error', message: `paused after ${consecutiveFailures} consecutive failures — fix the job and redeploy`, time: now }]
    : envelope.logs

  const { error: jobError } = await appTable<JobRow>(i.supabase, 'widget_app_jobs')
    .update({
      last_run_at: startedAt,
      last_status: status,
      last_error: error,
      next_run_at: nextRunAt,
      consecutive_failures: consecutiveFailures,
      attempts: 0,
      lease_until: null,
      ...(failed ? {} : { last_ok_at: finishedAt }),
      ...(autoPaused ? { enabled: false, pause_reason: 'failing' } : {})
    })
    .eq('deployment_id', i.deployment.id)
    .eq('name', i.job.name)
  if (jobError) throw new Error(`job settle failed: ${jobError.message}`)

  const { error: depError } = await appTable<DeploymentRow>(i.supabase, 'widget_app_deployments')
    .update({
      last_run_at: startedAt,
      last_status: status,
      last_error: error,
      consecutive_failures: consecutiveFailures,
      updated_at: finishedAt,
      ...(failed ? {} : { last_ok_at: finishedAt }),
      ...(autoPaused ? { status: 'paused', pause_reason: 'failing' } : {})
    })
    .eq('id', i.deployment.id)
  if (depError) throw new Error(`deployment settle failed: ${depError.message}`)
  if (autoPaused) {
    logDeploymentLifecycle(i.deployment, 'pause', 'ok', `paused after ${consecutiveFailures} consecutive failures`, i.event, { reason: 'failing', job: i.job.name })
    forgetDeployment(i.deployment.id)
    await announceAppPause(i.supabase, i.deployment, { job: i.job.name, failures: consecutiveFailures, error })
  }

  await bumpAppUsage(i.supabase, i.deployment.id, 'job', envelope)

  return { status, durationMs, logs, error, consecutiveFailures, autoPaused }
}

/**
 * Tell the deployer their app was paused. A backend that quietly stops is the
 * worst outcome of the feature — the user believes something is running for them
 * and nothing is — so the pause lands in the alert inbox as a `notify` signal.
 * Never throws: the pause is already persisted. (The `_wa/notify` route is the
 * other stream's; the row is inserted directly here.)
 */
/** What a pause means for the owner, in one line. */
function pauseDescription(detail: { reason?: 'failing' | 'plan' | 'credits'; job?: string; failures?: number; error?: string | null }): string {
  switch (detail.reason ?? 'failing') {
    case 'credits': return 'Out of credits: its jobs and agents are stopped until you top up.'
    case 'plan': return "Your plan's backend limit was reached: upgrade or remove another backend to resume it."
    default: {
      const agent = detail.job ? agentOfJob(detail.job) : null
      const what = agent ? `Agent ${agent}` : detail.job ? `Job ${detail.job}` : 'A job'
      return `${what} failed ${detail.failures ?? 'several'} times in a row${detail.error ? `: ${detail.error.slice(0, 200)}` : ''}. Fix it, then Run now or redeploy.`
    }
  }
}

/**
 * A backend stopped on its own (failing, plan, credits): the signal row its history keeps,
 * and an alert in the owner's Notices plus a push — they may not have the app open, and
 * a widget whose agents silently stopped is the one thing they must hear about.
 */
export async function announceAppPause(
  supabase: Db,
  deployment: Pick<DeploymentRow, 'id' | 'deployer_id' | 'slug' | 'manifest' | 'widget_id'>,
  detail: { reason?: 'failing' | 'plan' | 'credits'; job?: string; failures?: number; error?: string | null }
): Promise<void> {
  const app = deployment.manifest?.name ?? deployment.slug
  await announceToOwner(supabase, deployment.deployer_id, {
    level: 'warn',
    kind: 'alert',
    source: 'widget-app',
    title: `${app} paused`,
    description: pauseDescription(detail),
    meta: { deploymentId: deployment.id, app: deployment.slug, reason: detail.reason ?? 'failing', ...(detail.job ? { job: detail.job } : {}) }
  }, { origin: 'server:widget-app', url: widgetNoticeUrl(deployment.widget_id), tag: `app-paused:${deployment.id}`, data: { deploymentId: deployment.id } })
  try {
    const { error } = await appTable<SignalInsert>(supabase, 'widget_app_signals').insert({
      deployment_id: deployment.id,
      user_id: deployment.deployer_id,
      topic: 'app.paused',
      payload: {
        reason: detail.reason ?? 'failing',
        app: deployment.manifest?.name ?? deployment.slug,
        slug: deployment.slug,
        ...(detail.job ? { job: detail.job } : {}),
        ...(detail.failures !== undefined ? { failures: detail.failures } : {}),
        error: detail.error ?? null
      },
      delivery: 'notify'
    })
    if (error) console.warn('[widget-apps] pause signal failed', deployment.id, error.message)
  } catch (err) {
    console.warn('[widget-apps] pause signal failed', deployment.id, err instanceof Error ? err.message : err)
  }
}
