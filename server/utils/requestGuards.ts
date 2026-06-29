// Request-shape guards for the AI codegen + connector proxy routes.
//
// These routes are unauthenticated today (real session auth is the deferred phase
// two), so the cheapest, highest-value protection against the operator's Anthropic
// key being drained — or the shared egress IP being banned — is to bound what a
// single request can carry. This module holds the tunable limits and the pure,
// testable validators the routes call after parsing the body. The Nitro middleware
// adds the coarse per-IP rate limit and the body byte cap on top.
// See SCALABILITY_FINDINGS.md #1-4.

export type GuardScope = 'codegen' | 'connector'

export interface RateRule {
  limit: number
  windowMs: number
}

/** Default per-IP request budgets. Codegen is the expensive (Opus, 64k-token)
 *  path, so it gets a tighter budget than the connector proxies. The middleware
 *  allows env overrides (NEXOW_CODEGEN_RPM / NEXOW_CONNECTOR_RPM). */
export const RATE_RULES: Record<GuardScope, RateRule> = {
  codegen: { limit: 20, windowMs: 60_000 },
  connector: { limit: 120, windowMs: 60_000 }
}

/** Hard cap on the declared request-body size, per scope. Codegen bodies carry
 *  prompt + previous code (+ for links, two widget sources), so they get more
 *  headroom; connector bodies are tiny (keys + path + query). */
export const MAX_BODY_BYTES: Record<GuardScope, number> = {
  codegen: 512 * 1024,
  connector: 32 * 1024
}

/** Overall wall-clock budget for a streaming codegen request. Past this the route
 *  aborts the Anthropic call so an abandoned or stalled generation can't keep
 *  spending tokens with no consumer. See SCALABILITY_FINDINGS.md #7. */
export const CODEGEN_TIMEOUT_MS = 120_000

/** Per-field caps applied to the parsed codegen bodies (characters / item counts).
 *  Generous enough for real use; they exist to reject a single pathological field
 *  that slips under the total byte cap and would inflate the Anthropic call. */
export const FIELD_CAPS = {
  prompt: 16_000,
  code: 200_000, // previousCode, source.code, target.code
  historyItems: 100,
  historyPrompt: 16_000,
  providers: 64,
  docIndex: 256,
  docPaths: 512
} as const

/** Map a request path to the scope it falls under, or null if it isn't guarded. */
export function guardScope(path: string): GuardScope | null {
  const p = path.split('?')[0] ?? path
  if (p.startsWith('/api/widgets/') || p.startsWith('/api/links/')) return 'codegen'
  if (p.startsWith('/api/connectors/')) return 'connector'
  return null
}

export interface Violation {
  statusCode: number
  message: string
}

function capString(label: string, value: unknown, max: number): Violation | null {
  if (typeof value === 'string' && value.length > max) {
    return { statusCode: 413, message: `${label} exceeds the ${max}-character limit` }
  }
  return null
}

function capArray(label: string, value: unknown, max: number): Violation | null {
  if (Array.isArray(value) && value.length > max) {
    return { statusCode: 413, message: `${label} exceeds the ${max}-item limit` }
  }
  return null
}

const asRecord = (v: unknown): Record<string, unknown> => (v ?? {}) as Record<string, unknown>

/** Validate a POST /api/widgets/generate body. Returns the first violation, or
 *  null if every field is within its cap. */
export function validateWidgetGenerateBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('prompt', b.prompt, FIELD_CAPS.prompt),
    capString('previousCode', b.previousCode, FIELD_CAPS.code),
    capArray('history', b.history, FIELD_CAPS.historyItems),
    capArray('providers', b.providers, FIELD_CAPS.providers),
    capArray('docIndex', b.docIndex, FIELD_CAPS.docIndex)
  ]
  if (Array.isArray(b.history)) {
    for (const h of b.history) checks.push(capString('history.prompt', asRecord(h).prompt, FIELD_CAPS.historyPrompt))
  }
  if (Array.isArray(b.docIndex)) {
    for (const d of b.docIndex) checks.push(capArray('docIndex.paths', asRecord(d).paths, FIELD_CAPS.docPaths))
  }
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/links/generate body. */
export function validateLinkGenerateBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const src = asRecord(b.source)
  const tgt = asRecord(b.target)
  const checks: (Violation | null)[] = [
    capString('prompt', b.prompt, FIELD_CAPS.prompt),
    capString('previousCode', b.previousCode, FIELD_CAPS.code),
    capArray('history', b.history, FIELD_CAPS.historyItems),
    capString('source.code', src.code, FIELD_CAPS.code),
    capString('target.code', tgt.code, FIELD_CAPS.code),
    capArray('source.history', src.history, FIELD_CAPS.historyItems),
    capArray('target.history', tgt.history, FIELD_CAPS.historyItems)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/widgets/title body (prompt only). */
export function validateTitleBody(body: unknown): Violation | null {
  return capString('prompt', asRecord(body).prompt, FIELD_CAPS.prompt)
}
