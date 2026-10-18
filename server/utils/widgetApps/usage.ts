// Per-deployment usage metering — the one caller of `widget_app_usage_bump`.
//
// The dispatcher does not report CPU, so what is metered is what Nitro can see:
// wall time and `_wa` calls, per deployment, per UTC day (`widget_app_usage`,
// migration 0166). Best-effort by construction: a counter must never cost a caller
// their response or a job its settle, so a failed RPC is logged and forgotten.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { appRpc, type InvocationEnvelope } from './deployments'

export type UsageKind = 'api' | 'job' | 'event' | 'tool' | 'test'

export async function bumpAppUsage(
  supabase: SupabaseClient<Database>,
  deploymentId: string,
  kind: UsageKind,
  envelope: Pick<InvocationEnvelope, 'ok' | 'usage'>
): Promise<void> {
  try {
    const { error } = await appRpc(supabase, 'widget_app_usage_bump', {
      p_deployment: deploymentId,
      p_trigger: kind,
      p_invocations: 1,
      p_errors: envelope.ok ? 0 : 1,
      p_wall_ms: Math.max(0, Math.round(envelope.usage.wallMs || 0)),
      p_wa_calls: Math.max(0, Math.round(envelope.usage.waCalls || 0)),
      p_ai_tokens: 0
    })
    if (error) console.warn('[widget-apps] usage bump failed', deploymentId, error.message)
  } catch (err) {
    console.warn('[widget-apps] usage bump failed', deploymentId, err instanceof Error ? err.message : err)
  }
}
