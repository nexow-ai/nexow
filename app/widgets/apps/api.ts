// The Backend-tab's view of the widget-apps routes (/api/widgets/apps/*).
//
// Types only, and the client's copy of the contract on purpose: the routes are written
// against the same shapes, and the composable (useWidgetApp) is the one place that calls
// them. Every field here is what the UI reads; anything the server adds beyond this is
// ignored rather than trusted. Pure leaf — no Nuxt, no DOM.

import type { WidgetAppStatusState, WidgetAppTarget } from '~/widgets/apps/record'

/** widget_app_deployments.status as the server reports it. */
import type { AppManifest } from '~/widgets/apps/manifest'
import type { AgentRunEvent } from '~/agents/runContract'

export type DeploymentStatus = 'deploying' | 'active' | 'failed' | 'paused' | 'removed'

export type RunStatus = 'ok' | 'error' | 'timeout'

export interface AppJobRow {
  name: string
  schedule: string
  interval_ms: number | null
  enabled: boolean
  next_run_at: string | null
  lease_until: string | null
  attempts: number | null
  consecutive_failures: number | null
  pause_reason: string | null
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null
  last_error: string | null
}

export interface AppRunLog {
  level: string
  message: string
  time: string | number | null
}

export interface AppRunRow {
  id: string
  trigger: string
  name: string | null
  status: RunStatus
  started_at: string | null
  finished_at: string | null
  duration_ms: number | null
  wa_calls: number | null
  logs: AppRunLog[]
  error: string | null
  caller_id: string | null
  /** A declared agent's run (trigger 'agent'): its report, step timeline, tokens, model. */
  summary?: string | null
  events?: AgentRunEvent[] | null
  usage?: { inputTokens?: number; outputTokens?: number } | null
  model?: string | null
}

/** One declared agent's memory, as the Agents tab shows it. */
export interface AppAgentMemory {
  agent: string
  text: string
  updatedAt: number | null
}

export interface AppSecretRow {
  name: string
  set: boolean
  updatedAt?: string | null
}

/** The viewer's OWN deployment of a lineage (null when they never deployed it). */
export interface OwnDeployment {
  id: string
  /** What is deployed. `heldRoutes`: routes served owner-only until the owner approves. */
  manifest?: AppManifest & { heldRoutes?: Record<string, string> }
  slug?: string
  status: DeploymentStatus
  status_error: string | null
  version_id: string | null
  enabled: boolean
  pause_reason: string | null
  consecutive_failures: number | null
  last_run_at: string | null
  last_ok_at: string | null
  last_status: string | null
  last_error: string | null
  deployed_at: string | null
  jobs: AppJobRow[]
  /** Newest first, capped by the server (20). */
  runs: AppRunRow[]
  secrets: AppSecretRow[]
  membersCount: number
  /** Declared agents' runs (trigger 'agent'), newest first — kept out of `runs`. */
  agentRuns?: AppRunRow[]
  agentMemory?: AppAgentMemory[]
}

/** The lineage's canonical deployment — the author's — as far as a viewer may know. */
export interface CanonicalDeployment {
  id: string
  deployerId: string
  status: DeploymentStatus
  live: boolean
}

export interface AppStatusResponse {
  /** Absent from an older server, which means nothing is known either way. */
  engine?: 'node' | 'wfp' | 'off'
  own: OwnDeployment | null
  canonical: CanonicalDeployment | null
}

export interface DeployResponse {
  ok: boolean
  deployment?: Partial<OwnDeployment> & { id: string }
  /** A refusal: deploy.post.ts answers `{ ok: false, reason, message, issues? }`. */
  reason?: string
  message?: string
  issues?: string[]
  error?: string
}

export interface RunJobResponse {
  ok: boolean
  status?: RunStatus
  durationMs?: number
  logs?: AppRunLog[]
  error?: string
}

export interface AppMember {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
  role: string
  status: string
  joinedAt?: string | null
}

export interface CallRouteResponse {
  status: number
  body: unknown
  ms: number
}

/** The state a deployment status folds into on the widget head (WidgetAppStatus.state). */
export function deploymentToRecordState(status: DeploymentStatus | null | undefined): WidgetAppStatusState {
  switch (status) {
    case 'deploying': return 'deploying'
    case 'active': return 'live'
    case 'failed': return 'error'
    case 'paused': return 'paused'
    default: return 'none'
  }
}

/** The one line the UI says about which backend a copy talks to. */
export function describeTarget(target: WidgetAppTarget, own: OwnDeployment | null, canonical: CanonicalDeployment | null): {
  state: WidgetAppStatusState
  deploymentId: string | null
} {
  if (target === 'own') {
    return { state: deploymentToRecordState(own?.status), deploymentId: own?.id ?? null }
  }
  if (canonical) {
    return { state: canonical.live ? 'live' : deploymentToRecordState(canonical.status), deploymentId: canonical.id }
  }
  // No canonical deployment yet: an author's own copy IS the canonical one once it deploys.
  return { state: deploymentToRecordState(own?.status), deploymentId: own?.id ?? null }
}
