// Server-boundary hardening for the AI codegen + connector proxy routes.
//
// Those routes are otherwise open: the codegen routes spend the operator's
// server-side Anthropic key (Opus, up to 64k tokens) on any POST, and the
// connector proxies relay traffic to external venues from the deployment's shared
// egress IP. This middleware is the thin, auth-independent first line of defence:
//
//   1. an optional shared-secret gate on the codegen routes (opt-in via
//      NUXT_CODEGEN_SECRET) so the key-spending endpoints can be fenced off until
//      real auth lands;
//   2. a coarse per-IP rate limit;
//   3. a hard cap on the declared request-body size.
//
// Per-field caps and the streaming abort/timeout live in the routes themselves
// (validate*Body() + AbortController). Real session auth and per-account token
// budgets are the deferred phase two. See SCALABILITY_FINDINGS.md #1-4, #7.
//
// The `0.` prefix orders this ahead of any future middleware so the guard runs
// first.

import { guardScope, MAX_BODY_BYTES, RATE_RULES, type GuardScope } from '../utils/requestGuards'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../utils/rateLimit'

// In-memory, per-process store keyed by `${scope}:${ip}`. Coarse by design and
// adequate for a single-instance deployment; swap for a shared store when running
// multiple instances.
const rateStore = new Map<string, RateLimitState>()

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function ruleFor(scope: GuardScope) {
  const base = RATE_RULES[scope]
  const env = scope === 'codegen' ? 'NEXOW_CODEGEN_RPM' : 'NEXOW_CONNECTOR_RPM'
  return { limit: intEnv(env, base.limit), windowMs: base.windowMs }
}

export default defineEventHandler((event) => {
  const scope = guardScope(event.path || '')
  if (!scope) return

  // 1. Shared-secret gate (codegen only, opt-in). Until real auth exists this lets
  //    an operator require a header on the routes that spend the Anthropic key.
  if (scope === 'codegen') {
    const secret = process.env.NUXT_CODEGEN_SECRET
    if (secret && getRequestHeader(event, 'x-nexow-codegen-secret') !== secret) {
      throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    }
  }

  // 2. Per-IP rate limit.
  const now = Date.now()
  if (rateStore.size > 10_000) pruneRateLimit(rateStore, now)
  const ip = getRequestIP(event, { xForwardedFor: true }) || 'unknown'
  const rule = ruleFor(scope)
  const rl = hitRateLimit(rateStore, `${scope}:${ip}`, rule.limit, rule.windowMs, now)
  setResponseHeader(event, 'x-ratelimit-limit', String(rule.limit))
  setResponseHeader(event, 'x-ratelimit-remaining', String(rl.remaining))
  if (!rl.allowed) {
    setResponseHeader(event, 'retry-after', rl.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  // 3. Hard body-size cap on the declared length. Rejects obviously oversized
  //    payloads before they are buffered or forwarded; the routes additionally
  //    enforce per-field caps on the parsed body (defends against a lying
  //    Content-Length).
  if (event.method === 'POST') {
    const declared = Number(getRequestHeader(event, 'content-length') || 0)
    if (declared > MAX_BODY_BYTES[scope]) {
      throw createError({ statusCode: 413, statusMessage: 'Request body too large' })
    }
  }
})
