// Server-boundary hardening for the AI codegen + connector proxy routes.
//
// Those routes are otherwise open: the codegen routes spend the operator's
// server-side Anthropic key (Opus, up to 64k tokens) on any POST, and the
// connector proxies relay traffic to external venues from the deployment's shared
// egress IP. This middleware is the thin, auth-independent first line of defence:
//
//   0. an operator kill-switch for platform-mode codegen (codegen + title — the
//      routes that spend the OPERATOR'S key). It is ON by default: those routes are
//      now credit-gated (openCreditGate authenticates the Supabase user and reserves
//      credits BEFORE any Anthropic call), so an anonymous caller gets 401 and a
//      broke user 402 — never an un-metered drain. An operator can still hard-disable
//      platform codegen (BYOK-only deployment) with NEXOW_PLATFORM_CODEGEN=0, which
//      makes these routes 503.
//   1. an optional shared-secret gate on the key-spending routes (codegen + title,
//      opt-in via NUXT_CODEGEN_SECRET) so they can be fenced off when enabled;
//   2. a coarse per-IP rate limit (XFF honored only behind a trusted proxy, via
//      NEXOW_TRUST_PROXY);
//   3. a required, capped request-body size (411 if no Content-Length, 413 if over).
//
// The connector proxies are BYOK (caller's own venue keys, no operator spend) and
// are intentionally NOT behind the off-switch — they stay available so a fully-local
// user can still reach CORS-blocked venues that have no browser-direct path.
//
// Per-field caps and the streaming abort/timeout live in the routes themselves
// (validate*Body() + AbortController). Real session auth and per-account token
// budgets are the deferred phase two. See SCALABILITY_FINDINGS.md #1-4, #7.
//
// The `0.` prefix orders this ahead of any future middleware so the guard runs
// first.

import type { H3Event } from 'h3'
import { guardScope, MAX_BODY_BYTES, RATE_RULES, type GuardScope } from '../utils/requestGuards'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../utils/rateLimit'
import { applyMarketingCors } from '../utils/marketingCors'
import { readBoolEnv, readBoolEnvDefault, readIntEnv, readEventEnv } from '../utils/runtimeEnv'

// In-memory, per-process store keyed by `${scope}:${ip}`. Coarse by design and
// adequate for a single-instance deployment; swap for a shared store when running
// multiple instances.
const rateStore = new Map<string, RateLimitState>()

/** Shared-secret gate for platform codegen. Prefer runtimeConfig (reliable on
 *  Workers); fall back to the request-scoped env / process.env for dev/tests. */
function sharedCodegenSecret(event: H3Event): string {
  try {
    const fromConfig = useRuntimeConfig(event).codegenSecret
    if (fromConfig) return fromConfig
  } catch {
    // useRuntimeConfig is unavailable outside a Nitro/Nuxt context (e.g. node tests)
  }
  return readEventEnv(event, 'NUXT_CODEGEN_SECRET') || ''
}

const RPM_ENV: Record<GuardScope, string> = {
  vm: 'NEXOW_VM_RPM',
  dao: 'NEXOW_DAO_RPM',
  codegen: 'NEXOW_CODEGEN_RPM',
  title: 'NEXOW_TITLE_RPM',
  connection: 'NEXOW_CONNECTION_RPM',
  community: 'NEXOW_COMMUNITY_RPM',
  auth: 'NEXOW_AUTH_RPM',
  bot: 'NEXOW_BOT_RPM',
  embed: 'NEXOW_EMBED_RPM',
  embedSession: 'NEXOW_EMBED_SESSION_RPM',
  billing: 'NEXOW_BILLING_RPM',
  market: 'NEXOW_MARKET_RPM',
  vault: 'NEXOW_VAULT_RPM',
  device: 'NEXOW_DEVICE_RPM',
  security: 'NEXOW_SECURITY_RPM',
  buildReport: 'NEXOW_BUILD_REPORT_RPM',
  buildLike: 'NEXOW_BUILD_LIKE_RPM',
  scrape: 'NEXOW_SCRAPE_RPM',
  rum: 'NEXOW_RUM_RPM',
  errors: 'NEXOW_ERRORS_RPM',
  widgetApp: 'NEXOW_WIDGET_APP_RPM',
  widgetAppTicket: 'NEXOW_WIDGET_APP_TICKET_RPM',
  phone: 'NEXOW_PHONE_RPM',
  copilotRuns: 'NEXOW_COPILOT_RUNS_RPM',
  roomLive: 'NEXOW_ROOM_LIVE_RPM',
  calls: 'NEXOW_CALLS_RPM',
  widgetActivity: 'NEXOW_WIDGET_ACTIVITY_RPM'
}

function ruleFor(event: H3Event, scope: GuardScope) {
  const base = RATE_RULES[scope]
  return { limit: readIntEnv(event, RPM_ENV[scope], base.limit), windowMs: base.windowMs }
}

export default defineEventHandler((event) => {
  const scope = guardScope(event.path || '')
  if (!scope) return

  // Only body-bearing POSTs are guarded. All guarded routes are POST-only, so
  // skipping other methods avoids 401'ing a CORS preflight (OPTIONS can't carry
  // the secret header) and leaves method handling to the route itself.
  if (event.method !== 'POST') return

  // The marketing-site forms post cross-origin: their CORS headers must go on before
  // any throw below, or the browser can't read a 429/411/413 and sees a network error.
  const p = (event.path || '').split('?')[0]
  if (p === '/api/newsletter' || p === '/api/contact') applyMarketingCors(event)

  // 0 + 1. Gates for the key-spending routes (codegen + title — both spend the
  //    operator's Anthropic key).
  if (scope === 'codegen' || scope === 'title') {
    // 0. Operator kill-switch. Platform codegen is ON by default — these routes are
    //    credit-gated downstream (openCreditGate: 401 anonymous, 402 no credits), so
    //    the operator's budget can't be drained un-metered. An operator can still opt
    //    OUT (BYOK-only deployment) with NEXOW_PLATFORM_CODEGEN=0 → 503.
    if (!readBoolEnvDefault(event, 'NEXOW_PLATFORM_CODEGEN', true)) {
      throw createError({
        statusCode: 503,
        statusMessage: 'Platform mode is disabled — use private mode (add your own Anthropic key)'
      })
    }
    // 1. Shared-secret gate. Opt-in: once platform codegen is enabled this lets an
    //    operator additionally fence the key-spending routes off behind a header.
    const secret = sharedCodegenSecret(event)
    if (secret && getRequestHeader(event, 'x-nexow-codegen-secret') !== secret) {
      throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    }
  }

  // 2. Per-IP rate limit. X-Forwarded-For is honored ONLY when NEXOW_TRUST_PROXY
  //    is set, because a client can spoof XFF to mint a fresh bucket per request
  //    and defeat the limit. Enable it only when a trusted reverse proxy rewrites
  //    the header; on a bare origin we fall back to the socket address.
  const now = Date.now()
  if (rateStore.size > 10_000) pruneRateLimit(rateStore, now)
  const ip = getRequestIP(event, { xForwardedFor: readBoolEnv(event, 'NEXOW_TRUST_PROXY') }) || 'unknown'
  const rule = ruleFor(event, scope)
  const rl = hitRateLimit(rateStore, `${scope}:${ip}`, rule.limit, rule.windowMs, now)
  setResponseHeader(event, 'x-ratelimit-limit', String(rule.limit))
  setResponseHeader(event, 'x-ratelimit-remaining', String(rl.remaining))
  if (!rl.allowed) {
    setResponseHeader(event, 'retry-after', rl.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  // 3. Body-size cap. A guarded POST must declare a Content-Length (411 if it's
  //    missing or non-numeric) so a chunked / length-stripped body can't slip past
  //    the cap and be buffered unbounded; over-cap is 413. The routes additionally
  //    enforce per-field caps on the parsed body (defends against a lying length).
  const cl = getRequestHeader(event, 'content-length')
  const declared = cl === undefined ? Number.NaN : Number(cl)
  if (!Number.isFinite(declared)) {
    throw createError({ statusCode: 411, statusMessage: 'Length Required' })
  }
  if (declared > MAX_BODY_BYTES[scope]) {
    throw createError({ statusCode: 413, statusMessage: 'Request body too large' })
  }
})
