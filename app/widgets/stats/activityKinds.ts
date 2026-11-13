// The vocabulary of widget activity (migration 0206), shared by the server that writes it
// (server/utils/widgetActivity.ts) and the Stats tab that reads it (useWidgetActivity).
// DOM-free and import-free: the Nitro bundle imports this file too.

export const ACTIVITY_CATEGORIES = ['ai', 'backend', 'api', 'network', 'compute', 'lifecycle'] as const
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number]

export const ACTIVITY_STATUSES = ['ok', 'error', 'timeout', 'refused'] as const
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number]

/** Every kind a writer may log, per category. The SQL check only enforces the shape
 *  (`^[a-z][a-z0-9-]{0,39}$`); this list is what the Stats tab knows how to draw. */
export const ACTIVITY_KINDS = {
  ai: [
    'build', // a builder chat turn or one-shot generation (generate.post.ts)
    'build-slice', // a detached build slice the widgets:build sweep ran
    'summarize', // chat compaction
    'prewarm', // the prompt-cache warm-up before a turn
    'title', // a title the builder asked for
    'auto-title', // the server-side first-build title + icon
    'meta', // the discovery metadata written when the widget is published
    'backend-chat', // a backend's ctx.ai.chat
    'backend-agent' // a backend's cloud agent, ctx.ai.agent
  ],
  backend: [
    'call', // the widget UI's ctx.backend.call
    'job', // a scheduled (or Run now) job
    'event', // a platform event handler (payment.verified)
    'tool' // a tool a cloud agent called
  ],
  api: [
    'endpoint', // a declarative public API endpoint
    'feed', // a profile data feed (0132)
    'app-route' // a backend app route at /<user>/apps/<slug>/…
  ],
  network: [
    'data', // a ctx.data call through a connection (reported by the browser that ran it)
    'http', // a ctx.http call through the host's proxy
    'stream' // a live stream's ticks between two reports (one row, `count` ticks)
  ],
  compute: [
    'vm-run', // a PC widget's running minutes
    'vm-storage' // a stopped PC's disk snapshot
  ],
  lifecycle: ['deploy', 'undeploy', 'pause', 'resume']
} as const satisfies Record<ActivityCategory, readonly string[]>

export type ActivityKind = (typeof ACTIVITY_KINDS)[ActivityCategory][number]

/** The scope key a PC widget's machine time is filed under (its code carries the vm key). */
export function vmActivityScope(vmKey: string): string {
  return `vm:${vmKey}`
}

/** The scope key a row is filed under: the lineage when the event knows it (backend and
 *  API rows), else the widget id (builder spend only knows the widget). Mirrors 0206. */
export function activityScope(lineageId: string | null | undefined, widgetId: string | null | undefined): string | null {
  if (lineageId) return lineageId
  if (widgetId) return `w:${widgetId}`
  return null
}

/** One row as the Stats tab reads it from `widget_activity` (snake_case, as stored). */
export interface WidgetActivityEvent {
  id: string
  scope: string
  widget_id: string | null
  lineage_id: string | null
  deployment_id: string | null
  invocation_id: string | null
  parent_invocation_id: string | null
  category: ActivityCategory
  kind: string
  name: string | null
  status: ActivityStatus
  http_status: number | null
  duration_ms: number | null
  wa_calls: number | null
  model: string | null
  tokens: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
  } | null
  credits: number
  /** 'private' only on the client: AI spend with the user's own key, recorded on this device. */
  mode: 'platform' | 'provider' | 'private' | null
  caller_id: string | null
  caller_username: string | null
  caller_role: string | null
  summary: string | null
  details: Record<string, unknown> | null
  created_at: string
}

/** One row of `widget_activity_series`. */
export interface WidgetActivityBucketRow {
  bucket: string
  category: ActivityCategory
  kind: string
  n: number
  errors: number
  tokens: number
  credits: number
  ms_sum: number
  ms_max: number
}
