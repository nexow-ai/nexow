// What each plan may deploy and how hard a deployed backend may run.
//
// ONE registry, pure and DOM-free like ~/billing/collabTiers, so the deploy route, the
// jobs sweep and the Backend tab all enforce and promise the same numbers. Two axes:
//
//   * COUNTS — how many backends an account may have deployed at once, and how many of
//     them may call AI. The deployment numbers are the ones plans.ts already advertised for
//     bots (10 / 30 / 300), so no account that converts its bots finds itself over quota;
//     the AI numbers are the agent quotas (3 / 10 / 100) for the same reason.
//   * LIMITS — the per-invocation and per-day ceilings snapshotted onto the deployment row
//     at deploy time (`deployments.limits`) and handed to the dispatcher on every call.
//     `cpuMs` and `subRequests` are ENFORCEMENT limits (the Worker is killed past them),
//     not measurements: the dispatcher does not report CPU back, so metering counts wall
//     time and `_wa` calls instead.
//
// Partner resolves to the sponsor rung everywhere else (~/billing/entitlements), and here
// too: it is a label on the invoice, not a fourth set of numbers.

import type { AppearanceTier } from '~/billing/entitlements'

/** Backends an account may keep deployed at once. */
export const DEPLOYMENT_QUOTAS: Record<AppearanceTier, number> = {
  free: 10,
  supporter: 30,
  sponsor: 300
}

/** Of those, how many may declare `permissions.ai` (each run spends the deployer's credits). */
export const AI_DEPLOYMENT_QUOTAS: Record<AppearanceTier, number> = {
  free: 3,
  supporter: 10,
  sponsor: 100
}

export interface WidgetAppLimits {
  /** CPU per invocation, passed to the dispatcher. */
  cpuMs: number
  /** Subrequests per invocation (every ctx.http and every `_wa` call is one). */
  subRequests: number
  /** The fastest schedule a job may run at. The sweep clamps, it does not refuse. */
  minScheduleMs: number
  /** Live rows across all of the app's collections. */
  rows: number
  /** Job invocations per UTC day across the deployment. */
  jobsPerDay: number
  /** ctx.ai.* calls per UTC day. */
  aiRunsPerDay: number
}

export const WIDGET_APP_LIMITS: Record<AppearanceTier, WidgetAppLimits> = {
  free: { cpuMs: 50, subRequests: 20, minScheduleMs: 15 * 60_000, rows: 2_000, jobsPerDay: 100, aiRunsPerDay: 0 },
  supporter: { cpuMs: 200, subRequests: 50, minScheduleMs: 5 * 60_000, rows: 10_000, jobsPerDay: 1_000, aiRunsPerDay: 50 },
  sponsor: { cpuMs: 1_000, subRequests: 100, minScheduleMs: 60_000, rows: 50_000, jobsPerDay: 5_000, aiRunsPerDay: 500 }
}

export function widgetAppLimits(tier: AppearanceTier): WidgetAppLimits {
  return WIDGET_APP_LIMITS[tier] ?? WIDGET_APP_LIMITS.free
}

/** A job's effective cadence under a plan: never faster than the plan floor. */
export function clampScheduleMs(requestedMs: number, tier: AppearanceTier): number {
  return Math.max(requestedMs, widgetAppLimits(tier).minScheduleMs)
}
