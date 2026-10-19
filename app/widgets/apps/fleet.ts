// The fleet view-model behind Monitor → Backends: how ONE deployment folds its jobs
// into "needs you" or "fine", and the day's totals across all of an account's
// deployed widget backends. The per-job rules stay health.ts's (botHealth — the same
// numbers the sweep acts on); this file only decides how a deployment's own status
// combines with them.
//
// The one non-obvious rule: a job is judged THROUGH its deployment. The server pauses
// and resumes the whole deployment, never one job — a deployment the owner paused
// leaves its jobs `enabled`, so judging a job row alone would call it "stalled" an hour
// later (its next_run_at is a leftover pointer, not a promise) and badge a backend the
// owner deliberately switched off.
//
// Pure leaf — no Nuxt, no DOM: unit-tested through test/composables/widgets/useWidgetAppFleet.test.ts.

import { botHealth, countNeedsAttention, type HealthInput } from '~/widgets/apps/health'

/** The deployment fields the fleet math reads (a structural subset of the DB row). */
export interface FleetDeploymentLike {
  id: string
  status: string
  pause_reason: string | null
}

/** The job fields the fleet math reads. */
export interface FleetJobLike {
  enabled: boolean
  next_run_at: string | null
  lease_until: string | null
  consecutive_failures: number | null
  pause_reason: string | null
  last_run_at: string | null
  last_status: string | null
  last_error: string | null
}

/** The usage fields the day's totals read. */
export interface FleetUsageLike {
  trigger: string
  invocations: number
  errors: number
  ai_tokens: number
}

/** Pause reasons the owner has to act on: the executor gave up on a failing job, the
 *  account ran out of credits, or the plan no longer covers this many backends. A
 *  pause the owner chose ('user'), privacy mode, or a migration hand-off is not one. */
export const ATTENTION_PAUSE_REASONS: readonly string[] = ['failing', 'credits', 'plan']

/** Is the DEPLOYMENT itself in a state the owner must act on (before its jobs)? */
export function deploymentNeedsAttention(d: FleetDeploymentLike): boolean {
  if (d.status === 'failed') return true
  return d.status === 'paused' && !!d.pause_reason && ATTENTION_PAUSE_REASONS.includes(d.pause_reason)
}

/** A job row as the health view-model should judge it — through its deployment (see
 *  the header): only an ACTIVE deployment's jobs are scheduled, and a job of a paused
 *  deployment carries the deployment's reason when it has none of its own. */
export function jobHealthInput(job: FleetJobLike, d: FleetDeploymentLike): HealthInput {
  const scheduled = d.status === 'active'
  return {
    enabled: job.enabled && scheduled,
    last_status: job.last_status,
    last_error: job.last_error,
    last_run_at: job.last_run_at,
    next_run_at: job.next_run_at,
    lease_until: job.lease_until,
    consecutive_failures: job.consecutive_failures,
    pause_reason: job.pause_reason ?? (scheduled ? null : d.pause_reason)
  }
}

/** Does this deployment need the owner — its own state, or any one of its jobs? */
export function deploymentAttention(
  d: FleetDeploymentLike,
  jobs: readonly FleetJobLike[],
  now: number = Date.now()
): boolean {
  if (deploymentNeedsAttention(d)) return true
  return jobs.some((job) => botHealth(jobHealthInput(job, d), now).needsAttention)
}

/**
 * The fleet's attention count — the number the Backends tab badges.
 *
 * A flagged deployment counts once, and its jobs are NOT counted on top: a backend
 * the executor auto-paused has its failing job auto-paused too, and "2 things need
 * you" for one broken backend would be a lie. Every other deployment contributes its
 * jobs through countNeedsAttention (botHealth), exactly as the sweep judges them.
 */
export function fleetNeedsAttention(
  deployments: readonly FleetDeploymentLike[],
  jobsByDeployment: Readonly<Record<string, readonly FleetJobLike[]>>,
  now: number = Date.now()
): number {
  let flagged = 0
  const inputs: HealthInput[] = []
  for (const d of deployments) {
    if (deploymentNeedsAttention(d)) {
      flagged++
      continue
    }
    for (const job of jobsByDeployment[d.id] ?? []) inputs.push(jobHealthInput(job, d))
  }
  return flagged + countNeedsAttention(inputs, now)
}

/** Is a deployment FAILING (as opposed to merely paused or stalled)? The executor
 *  marked it failed or paused it for failures, or one of its jobs is on a losing streak. */
export function deploymentFailing(
  d: FleetDeploymentLike,
  jobs: readonly FleetJobLike[],
  now: number = Date.now()
): boolean {
  if (d.status === 'failed') return true
  if (d.status === 'paused') return d.pause_reason === 'failing'
  if (d.status !== 'active') return false
  return jobs.some((job) => {
    const state = botHealth(jobHealthInput(job, d), now).state
    return state === 'retrying' || state === 'autoPaused'
  })
}

export interface FleetStats {
  /** Active and not failing. */
  live: number
  /** Paused for any reason other than failures. */
  paused: number
  /** Failed, auto-paused, or retrying a failing job. */
  failing: number
  /** Still deploying (in none of the three above). */
  deploying: number
  /** Scheduled job invocations today (UTC day, from widget_app_usage). */
  jobsToday: number
  /** Failed invocations of any trigger today. */
  errorsToday: number
  /** AI tokens spent today. */
  aiTokensToday: number
}

/** The stat bar: three disjoint deployment counts, then today's metered totals. */
export function fleetStats(
  deployments: readonly FleetDeploymentLike[],
  jobsByDeployment: Readonly<Record<string, readonly FleetJobLike[]>>,
  usageToday: readonly FleetUsageLike[],
  now: number = Date.now()
): FleetStats {
  const stats: FleetStats = { live: 0, paused: 0, failing: 0, deploying: 0, jobsToday: 0, errorsToday: 0, aiTokensToday: 0 }
  for (const d of deployments) {
    if (deploymentFailing(d, jobsByDeployment[d.id] ?? [], now)) stats.failing++
    else if (d.status === 'active') stats.live++
    else if (d.status === 'paused') stats.paused++
    else if (d.status === 'deploying') stats.deploying++
  }
  for (const u of usageToday) {
    if (u.trigger === 'job') stats.jobsToday += u.invocations || 0
    stats.errorsToday += u.errors || 0
    stats.aiTokensToday += u.ai_tokens || 0
  }
  return stats
}

/** widget_app_usage.day for "today": the row's `current_date` default is the
 *  database's day, which on Supabase is UTC — so the panel asks for the UTC date,
 *  not the viewer's local one. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10)
}
