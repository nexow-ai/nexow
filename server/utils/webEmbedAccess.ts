// Who may use which rung of the web-embed ladder, and whose Browserbase key pays
// for it. Shared by the /api/embeds/web routes so the answer can't drift
// between them.
//
// Two jobs:
//
//   1. `requireWebEmbedTier` — the hard gate. The client's copy of the tier is a
//      hint for what to OFFER; this is what decides what gets SERVED, because the
//      two paid rungs spend real money (a server fetch, or a metered Chrome).
//      Refused with 402 naming the plan, matching server/api/security/policy.post.ts:
//      a control that appears to work and then quietly does nothing is worse than
//      one that says no.
//
//   2. `remoteBrowserConfig` — key resolution. A caller may bring their OWN
//      Browserbase key (Connections → Services), in which case they pay their own
//      bill and we just broker the session. Otherwise the platform key covers it.
//      `endpoint`/`provider` are deployment-only and are never read from the body:
//      a caller who could name the endpoint could point the server anywhere. The
//      same goes for the session's context, proxy and resume page — the routes set
//      those from their own records (server/utils/webBrowserMemory.ts).

import type { H3Event } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import type { AppearanceTier } from '~/billing/entitlements'
import { webEmbedEntitled, webEmbedTier, type WebEmbedFeature } from '~/billing/webEmbedTiers'
import { authUserId } from './authUserId'
import { readAccountTier } from './accountTier'
import { serviceRoleClient } from './supabaseService'
import { readEventEnv } from './runtimeEnv'
import type { RemoteBrowserConfig } from './webEmbeds'

const PLAN_NAME: Record<AppearanceTier, string> = {
  free: 'Free',
  supporter: 'Lite',
  sponsor: 'Elite'
}

/** How each rung is named to the caller. Lower-case for the mid-sentence 401,
 *  capitalised for the sentence-initial 402 — and deliberately the same words the
 *  UI already used, so the gate reads as a new answer to an old question rather
 *  than a rename. */
const FEATURE_NAME: Record<WebEmbedFeature, string> = {
  insert: 'web embeds',
  serverPreview: 'server service',
  remoteBrowser: 'remote browser'
}

function sentenceCase(value: string): string {
  return `${value[0]?.toUpperCase() ?? ''}${value.slice(1)}`
}

/**
 * Assert the caller is signed in — and nothing more. For the routes that only hand
 * back or look at what the caller already has (release, history): those spend
 * nothing, and gating them on the plan would leak a session a lapsed plan opened.
 */
export async function requireEmbedUser(event: H3Event, feature: WebEmbedFeature = 'remoteBrowser'): Promise<string> {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: `Sign in to use ${FEATURE_NAME[feature]}` })
  return authUserId(user)
}

/**
 * Assert the caller is signed in AND entitled to `feature`. Returns their id and
 * tier so the handler doesn't re-read either.
 */
export async function requireWebEmbedTier(
  event: H3Event,
  feature: WebEmbedFeature
): Promise<{ userId: string; tier: AppearanceTier }> {
  const userId = await requireEmbedUser(event, feature)
  const tier = await readAccountTier(serviceRoleClient(), userId)
  if (!webEmbedEntitled(tier, feature)) {
    const required = webEmbedTier(feature)
    throw createError({
      statusCode: 402,
      statusMessage: `${sentenceCase(FEATURE_NAME[feature])} needs the ${PLAN_NAME[required]} plan`,
      data: { error: 'plan_required', feature, requiredTier: required, tier }
    })
  }
  return { userId, tier }
}

interface RemoteBrowserBody {
  viewport?: { width?: number; height?: number }
  browserbase?: { apiKey?: string; projectId?: string }
}

/** True when the request spends the caller's own Browserbase key. Their contexts
 *  live in their own Browserbase project, so they are remembered apart from ours. */
export function callerBrowserbaseKey(body?: RemoteBrowserBody | null): boolean {
  return !!body?.browserbase?.apiKey?.trim()
}

/**
 * The remote-browser provider config for this request: caller key first, then the
 * deployment's.
 *
 * Reads env through `readEventEnv` rather than bare `process.env` — on Cloudflare
 * Workers the secrets arrive as a request-scoped binding and `process.env` is
 * empty, which is exactly the shape of bug where the platform key works locally
 * and silently doesn't in production.
 */
export function remoteBrowserConfig(event: H3Event, body?: RemoteBrowserBody | null): RemoteBrowserConfig {
  const runtime = useRuntimeConfig(event)
  const callerKey = body?.browserbase?.apiKey?.trim() ?? ''
  const callerProjectId = body?.browserbase?.projectId?.trim() ?? ''
  return {
    endpoint: runtime.browserAgentEndpoint || readEventEnv(event, 'NEXOW_BROWSER_AGENT_ENDPOINT') || '',
    apiKey: runtime.browserAgentKey || readEventEnv(event, 'NEXOW_BROWSER_AGENT_KEY') || '',
    provider: runtime.browserAgentProvider || readEventEnv(event, 'NEXOW_BROWSER_AGENT_PROVIDER') || undefined,
    browserbaseApiKey: callerKey || runtime.browserbaseApiKey || readEventEnv(event, 'BROWSERBASE_API_KEY') || '',
    browserbaseProjectId:
      callerProjectId || runtime.browserbaseProjectId || readEventEnv(event, 'BROWSERBASE_PROJECT_ID') || '',
    // Seconds. Optional: the driver defaults to an hour, and a Browserbase plan with a
    // shorter cap sets this rather than failing every session.
    sessionTimeout: Number(readEventEnv(event, 'BROWSERBASE_SESSION_TIMEOUT')) || undefined,
    ...(body?.viewport ? { viewport: body.viewport } : {})
  }
}
