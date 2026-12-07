// Shared read-only proxy for the keyed monitoring and analytics services
// (Grafana, Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude,
// Metabase). Same contract as ./simpleKeyedProxy — the caller's OWN credential
// is attached server-side and never persisted — plus what these services need
// and that one cannot do:
//   - REGION hosts picked from a fixed table (Datadog sites, EU instances), so a
//     cloud venue can never be pointed anywhere else;
//   - a user BASE URL for self-hosted tools (Grafana, Prometheus, Metabase):
//     https only, no credentials or query in it, never a private/local host,
//     and redirects are refused (a public host must not bounce the request
//     into our network);
//   - auth schemes beyond one header (Bearer, PagerDuty's `Token token=`,
//     Datadog's key pair, Amplitude's Basic);
//   - POST only to an explicit list of READ queries (HogQL, a saved Metabase
//     question, Grafana's datasource query, Datadog log/metric search), with the
//     JSON body passed as params.body — the Google pack's convention. Everything
//     else is GET under the service's API prefix.

import { isRefusedDbHost } from './net/privateHost'
import { proxyErrorResponse } from './proxyError'

export interface ServiceRestBody {
  apiKey?: string
  /** Second credential (Datadog application key, Amplitude secret key). */
  secret?: string
  /** Self-hosted services: the instance URL. */
  baseUrl?: string
  /** Cloud services: a key of the spec's `regions` table. */
  region?: string
  path?: string
  params?: Record<string, string | number>
}

export interface ServiceRestSpec {
  label: string
  /** Fixed cloud hosts by region (first entry is the default). Absent → baseUrl. */
  regions?: Record<string, string>
  /** GET paths must start with one of these (or equal one, with exactPaths). */
  getPrefixes: string[]
  exactPaths?: boolean
  /** The only paths a POST may target (read queries). */
  postRoutes?: RegExp[]
  keyRequired: boolean
  secretRequired?: boolean
  /** Extra read-only check on a POST body (e.g. refuse GraphQL mutations). */
  checkBody?: (path: string, body: Record<string, unknown>) => void
  headers: (apiKey: string, secret: string) => Record<string, string>
}

const MAX_PARAMS = 40
/** Pinned Notion API version (the stable databases-era contract). */
export const NOTION_VERSION = '2022-06-28'

/** Slack Web API methods that only read. A path must equal /api/<method>. */
export const SLACK_READ_METHODS = [
  'auth.test',
  'team.info',
  'conversations.list',
  'conversations.info',
  'conversations.history',
  'conversations.replies',
  'conversations.members',
  'users.list',
  'users.info',
  'users.profile.get',
  'usergroups.list',
  'reactions.get',
  'pins.list',
  'bookmarks.list',
  'emoji.list',
  'search.messages'
]

/** A GraphQL body that can only read: a query string with no mutation or
 *  subscription operation. Fails closed — the word anywhere in the document
 *  (even in a comment) is refused rather than parsed around. */
export function assertGraphqlRead(body: Record<string, unknown>, label: string): void {
  const query = body.query
  if (typeof query !== 'string' || !query.trim()) throw new ServiceRestError(`${label} params.body needs a GraphQL query string`)
  if (/\b(mutation|subscription)\b/i.test(query)) {
    throw new ServiceRestError(`${label} is read-only: mutations and subscriptions are not allowed`)
  }
  for (const k of Object.keys(body)) {
    if (!['query', 'variables', 'operationName'].includes(k)) throw new ServiceRestError(`${label} body field '${k}' is not allowed`)
  }
}

const MAX_PARAM_LEN = 2000
const MAX_BODY_LEN = 32_000

const bearer = (k: string): Record<string, string> => (k ? { Authorization: `Bearer ${k}` } : {})

export const SERVICE_REST: Record<string, ServiceRestSpec> = {
  grafana: {
    label: 'Grafana',
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/ds\/query$/],
    keyRequired: false,
    headers: (k) => bearer(k)
  },
  prometheus: {
    label: 'Prometheus',
    getPrefixes: ['/api/v1/'],
    keyRequired: false,
    headers: (k) => bearer(k)
  },
  metabase: {
    label: 'Metabase',
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/card\/\d+\/query$/],
    keyRequired: true,
    headers: (k) => ({ 'X-API-Key': k })
  },
  datadog: {
    label: 'Datadog',
    regions: {
      us1: 'https://api.datadoghq.com',
      us3: 'https://api.us3.datadoghq.com',
      us5: 'https://api.us5.datadoghq.com',
      eu1: 'https://api.datadoghq.eu',
      ap1: 'https://api.ap1.datadoghq.com',
      ap2: 'https://api.ap2.datadoghq.com',
      gov: 'https://api.ddog-gov.com'
    },
    getPrefixes: ['/api/v1/', '/api/v2/'],
    postRoutes: [/^\/api\/v2\/logs\/events\/search$/, /^\/api\/v2\/query\/(timeseries|scalar)$/],
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ 'DD-API-KEY': k, 'DD-APPLICATION-KEY': s })
  },
  sentry: {
    label: 'Sentry',
    regions: { us: 'https://sentry.io', de: 'https://de.sentry.io' },
    getPrefixes: ['/api/0/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  pagerduty: {
    label: 'PagerDuty',
    regions: { us: 'https://api.pagerduty.com', eu: 'https://api.eu.pagerduty.com' },
    getPrefixes: ['/'],
    keyRequired: true,
    headers: (k) => ({ Authorization: `Token token=${k}`, Accept: 'application/vnd.pagerduty+json;version=2' })
  },
  posthog: {
    label: 'PostHog',
    regions: { us: 'https://us.posthog.com', eu: 'https://eu.posthog.com' },
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/(projects|environments)\/[A-Za-z0-9_-]+\/query\/?$/],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  // Brokers, read-only: account state, positions and market data. Order
  // placement is POST/PUT/DELETE and none of it is on the list.
  tradier: {
    label: 'Tradier',
    regions: { live: 'https://api.tradier.com', sandbox: 'https://sandbox.tradier.com' },
    getPrefixes: ['/v1/user/profile', '/v1/accounts/', '/v1/markets/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  etoro: {
    label: 'eToro',
    regions: { api: 'https://public-api.etoro.com' },
    getPrefixes: ['/api/v1/trading/info/', '/api/v1/market-data/', '/api/v2/market-data/'],
    keyRequired: true,
    secretRequired: true,
    // x-api-key = the app's public key, x-user-key = the account's user key;
    // every request needs a fresh x-request-id.
    headers: (k, s) => ({ 'x-api-key': k, 'x-user-key': s, 'x-request-id': globalThis.crypto.randomUUID() })
  },
  // Productivity tools with a personal/integration token.
  notion: {
    label: 'Notion',
    regions: { api: 'https://api.notion.com' },
    getPrefixes: ['/v1/pages/', '/v1/blocks/', '/v1/databases/', '/v1/users', '/v1/comments'],
    // Notion's search and database query are POST but read-only.
    postRoutes: [/^\/v1\/search$/, /^\/v1\/databases\/[A-Za-z0-9-]+\/query$/],
    keyRequired: true,
    headers: (k) => ({ ...bearer(k), 'Notion-Version': NOTION_VERSION })
  },
  linear: {
    label: 'Linear',
    regions: { api: 'https://api.linear.app' },
    getPrefixes: [],
    postRoutes: [/^\/graphql$/],
    keyRequired: true,
    // Personal API keys go in Authorization as-is (no Bearer).
    headers: (k) => ({ Authorization: k }),
    checkBody: (_path, body) => assertGraphqlRead(body, 'Linear')
  },
  slack: {
    label: 'Slack',
    regions: { api: 'https://slack.com' },
    // An exact list of Web API READ methods; chat.*, *.create, *.set… are absent.
    getPrefixes: SLACK_READ_METHODS.map((m) => `/api/${m}`),
    // Prefix matching would let '/api/users.list' admit '/api/users.listX';
    // Slack has no such methods, but exactness is enforced anyway.
    exactPaths: true,
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  amplitude: {
    label: 'Amplitude',
    regions: { us: 'https://amplitude.com', eu: 'https://analytics.eu.amplitude.com' },
    getPrefixes: ['/api/2/', '/api/3/'],
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ Authorization: `Basic ${btoa(`${k}:${s}`)}` })
  }
}

export class ServiceRestError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
  }
}

/** A self-hosted instance URL → its origin plus optional sub-path (no trailing
 *  slash). https only; no userinfo, query or fragment; never a private host. */
export function normalizeInstanceUrl(raw: string | undefined, label: string): string {
  const text = (raw ?? '').trim()
  if (!text) throw new ServiceRestError(`Enter your ${label} URL (https://…)`)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ServiceRestError(`Enter your ${label} URL as https://host[/path]`)
  }
  if (url.protocol !== 'https:') throw new ServiceRestError(`${label} URL must use https://`)
  if (url.username || url.password || url.search || url.hash) {
    throw new ServiceRestError(`${label} URL must not contain credentials, a query or a fragment`)
  }
  if (isRefusedDbHost(url.hostname)) {
    throw new ServiceRestError(`Private or local ${label} hosts are not reachable from the cloud`)
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export interface ResolvedServiceRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: unknown
  /** True for user-supplied hosts: redirects must not be followed. */
  userHost: boolean
}

/** Validate a proxy body against a service spec and build the upstream request.
 *  Pure (no I/O) so the whole boundary is unit-testable. */
export function resolveServiceRequest(spec: ServiceRestSpec, body: ServiceRestBody): ResolvedServiceRequest {
  const apiKey = (body?.apiKey ?? '').trim()
  const secret = (body?.secret ?? '').trim()
  if (spec.keyRequired && !apiKey) throw new ServiceRestError(`Missing ${spec.label} API key`)
  if (spec.secretRequired && !secret) throw new ServiceRestError(`Missing ${spec.label} secret key`)

  let base: string
  if (spec.regions) {
    const region = (body?.region ?? '').trim() || Object.keys(spec.regions)[0]!
    if (!Object.hasOwn(spec.regions, region)) throw new ServiceRestError(`Unknown ${spec.label} region '${region}'`)
    base = spec.regions[region]!
  } else {
    base = normalizeInstanceUrl(body?.baseUrl, spec.label)
  }

  const path = body?.path ?? ''
  if (!path.startsWith('/') || path.startsWith('//') || /\.\.|%2e|[?#\\\s]|\p{Cc}/iu.test(path)) {
    throw new ServiceRestError(`Invalid ${spec.label} path`)
  }

  const params = { ...(body?.params ?? {}) }
  const rawBody = params.body
  delete params.body
  const isPost = (spec.postRoutes ?? []).some((r) => r.test(path))
  if (!isPost && !spec.getPrefixes.some((p) => (spec.exactPaths ? path === p : path.startsWith(p)))) {
    throw new ServiceRestError(`${spec.label} path '${path}' is not on the read-only allow-list`)
  }
  if (rawBody !== undefined && !isPost) {
    throw new ServiceRestError(`${spec.label} path '${path}' takes no body (read-only GET)`)
  }

  const entries = Object.entries(params)
  if (entries.length > MAX_PARAMS) throw new ServiceRestError(`Too many ${spec.label} query params`)
  const qs = new URLSearchParams()
  for (const [k, v] of entries) {
    const s = String(v)
    if (s.length > MAX_PARAM_LEN) throw new ServiceRestError(`${spec.label} param '${k}' is too long`)
    qs.set(k, s)
  }

  let parsedBody: unknown
  if (isPost) {
    const text = typeof rawBody === 'string' ? rawBody : '{}'
    if (text.length > MAX_BODY_LEN) throw new ServiceRestError(`${spec.label} query body is too large`)
    try {
      parsedBody = JSON.parse(text)
    } catch {
      throw new ServiceRestError(`${spec.label} params.body must be a JSON string`)
    }
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      throw new ServiceRestError(`${spec.label} params.body must be a JSON object`)
    }
    spec.checkBody?.(path, parsedBody as Record<string, unknown>)
  }

  const query = qs.toString()
  return {
    url: `${base}${path}${query ? `?${query}` : ''}`,
    method: isPost ? 'POST' : 'GET',
    headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json', ...spec.headers(apiKey, secret) },
    body: parsedBody,
    userHost: !spec.regions
  }
}

export async function handleServiceRest(id: string, body: ServiceRestBody): Promise<unknown> {
  const spec = Object.hasOwn(SERVICE_REST, id) ? SERVICE_REST[id] : undefined
  if (!spec) throw createError({ statusCode: 400, statusMessage: 'Unknown service' })
  let req: ResolvedServiceRequest
  try {
    req = resolveServiceRequest(spec, body)
  } catch (err) {
    if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }
  try {
    return await $fetch<unknown>(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body as Record<string, unknown> | undefined,
      timeout: 15_000,
      redirect: req.userHost ? 'manual' : 'follow',
      // A manual redirect comes back as the 3xx itself (or status 0 where the
      // runtime makes it opaque); either way it is refused, never followed.
      onResponse({ response }) {
        if (req.userHost && (response.status === 0 || (response.status >= 300 && response.status < 400))) {
          throw new ServiceRestError(`${spec.label} answered with a redirect; enter the final https URL of the instance`, 502)
        }
      }
    })
  } catch (err: unknown) {
    if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    const cause = (err as { cause?: unknown }).cause
    if (cause instanceof ServiceRestError) throw createError({ statusCode: cause.statusCode, statusMessage: cause.message })
    const status = (err as { statusCode?: number; status?: number }).statusCode ?? (err as { status?: number }).status
    if (status === 401 || status === 403) {
      throw createError({ statusCode: status, statusMessage: credentialRefusal(spec.label, status, (err as { data?: unknown }).data) })
    }
    throw createError(proxyErrorResponse(err, spec.label))
  }
}

/** A readable 401/403: these services put the reason in assorted fields
 *  (Sentry/PostHog `detail`, Datadog `errors[]`, PagerDuty `error.message`,
 *  eToro `errorMessage`, Tradier `fault.faultstring`). */
export function credentialRefusal(label: string, status: number, data: unknown): string {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const nested = d.error && typeof d.error === 'object' ? (d.error as Record<string, unknown>) : {}
  const meta = nested.metadata && typeof nested.metadata === 'object' ? (nested.metadata as Record<string, unknown>) : {}
  // Datadog: errors: ['Forbidden']; GraphQL (Linear): errors: [{ message }].
  const list = Array.isArray(d.errors)
    ? d.errors
        .map((e) => (typeof e === 'string' ? e : (e as { message?: unknown })?.message))
        .filter((m): m is string => typeof m === 'string' && !!m)
        .join('; ')
    : ''
  const fault = d.fault && typeof d.fault === 'object' ? (d.fault as Record<string, unknown>).faultstring : undefined
  const reason = [d.detail, meta.details, nested.message, d.message, d.errorMessage, fault, list].find(
    (v) => typeof v === 'string' && v.trim()
  )
  const base = status === 401 ? `${label} rejected the credentials (401)` : `${label} refused access (403): check the key's scopes`
  return reason ? `${base} — ${String(reason).trim().slice(0, 200)}` : base
}
