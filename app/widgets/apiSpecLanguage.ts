// The widget API spec language (re-exported by apiSpec.ts, which holds the header that
// explains it, its validation and its derived views): bounds, auth tiers, values and
// refs, params, the transform pipeline, steps, and the endpoint/controller/spec shapes.
import {
  type PublishableDataMethod
} from '~/widgets/dataSignature'

// ─────────────────────────────────────────────────────────────────────────────
// Bounds. Every one of these is also a SQL constraint in the migration; the two
// halves are a dual whitelist in the widget-traceability sense, and
// test/widgets/apiSpec.test.ts asserts the numbers here match the DDL comment.
// ─────────────────────────────────────────────────────────────────────────────

/** Controllers one widget may declare. A widget is not a microservice fleet. */
export const MAX_CONTROLLERS = 8
/** Endpoints per controller, and in total. The total is what actually bounds the
 *  published surface — a hostile spec would otherwise use one controller. */
export const MAX_ENDPOINTS_PER_CONTROLLER = 12
export const MAX_ENDPOINTS = 32
/** Steps in one handler. Long enough for fetch → reshape → respond with room to
 *  spare; short enough that a request's worst case is legible. */
export const MAX_STEPS = 12
/** Operations in one transform pipeline. */
export const MAX_TRANSFORM_OPS = 12
/** Declared parameters on one endpoint. */
export const MAX_PARAMS = 16
/** Values in one param's enum — the same bound dataFeedPublish uses when it
 *  widens a recorded scalar into a published enum. */
export const MAX_ENUM_VALUES = 24
/** Rows a records.query step may return, and a records.put may write at once. */
export const MAX_QUERY_ROWS = 1000
export const MAX_WRITE_ROWS = 100
/** Serialized size of one stored record, and of a whole response. The response
 *  cap matches widget_data_cache's payload constraint (0132) so a response can
 *  always be cached. */
export const MAX_RECORD_BYTES = 16 * 1024
export const MAX_RESPONSE_BYTES = 1024 * 1024
/** Depth of a `$ref` path — `steps.quotes.rows.0.close` is already 5. */
export const MAX_REF_DEPTH = 8
/** Characters in one string literal a spec may carry. */
export const MAX_LITERAL_CHARS = 4096

/** Cache TTL bounds for a GET endpoint, matching widget_data_feeds.ttl_seconds. */
export const MIN_TTL_SECONDS = 0
export const MAX_TTL_SECONDS = 86_400

// ─────────────────────────────────────────────────────────────────────────────
// Auth tiers.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Who may call an endpoint.
 *
 *   public — anybody, signed in or not. A GET is edge-cacheable; a POST is not,
 *            and carries the tightest rate limit in the system because it is the
 *            only way an anonymous stranger can cause a write.
 *   user   — any Nexow account: a signed-in browser session, or an API token
 *            (`nxw_…`) the account issued. May be narrowed further by the
 *            author's social graph via `audience`.
 *   owner  — only the widget's lineage owner. The private half of a widget's
 *            API: an admin action, a re-index, a secret read.
 *
 * ORDERED, weakest first. An endpoint's effective tier can be RAISED by the
 * feed's own setting but never lowered — see effectiveAuth().
 */
export const API_AUTH_TIERS = ['public', 'user', 'owner'] as const
export type WidgetApiAuth = (typeof API_AUTH_TIERS)[number]

const AUTH_RANK: Record<WidgetApiAuth, number> = { public: 0, user: 1, owner: 2 }

/** The stricter of two tiers. Used to apply a widget-wide minimum over an
 *  endpoint's own setting, so "make everything private" is one control and
 *  cannot be undone by a single endpoint declaring itself public. */
export function effectiveAuth(endpoint: WidgetApiAuth, minimum: WidgetApiAuth): WidgetApiAuth {
  return AUTH_RANK[endpoint] >= AUTH_RANK[minimum] ? endpoint : minimum
}

export function isAuthTier(value: unknown): value is WidgetApiAuth {
  return typeof value === 'string' && (API_AUTH_TIERS as readonly string[]).includes(value)
}

/**
 * Optional narrowing of the `user` tier by the owner's social graph — the feed
 * vocabulary from 0127/0132, reused verbatim so a person's audience means one
 * thing everywhere in the product.
 *
 * Only meaningful when auth is `user`: `public` has no viewer to place in a
 * graph, and `owner` is already the narrowest tier there is.
 */
export const API_AUDIENCES = ['everyone', 'followers', 'friends', 'friend_tag'] as const
export type WidgetApiAudience = (typeof API_AUDIENCES)[number]

// ─────────────────────────────────────────────────────────────────────────────
// Values: literals and refs. Rule 2 lives here.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A JSON value a spec may carry inline.
 *
 * Deliberately NOT recursive (`… | ApiLiteral[] | { [k: string]: ApiLiteral }`).
 * WidgetRecord embeds a spec, and a self-referential type at that depth made
 * TypeScript give up structurally comparing widget records at all —
 * `useWidgetVersions.ts` failed with "Type instantiation is excessively deep".
 * Nested shape is checked at RUNTIME by validateApiSpec (checkValue walks every
 * level and bounds the depth), which is the real gate; the static type only has
 * to say "JSON-ish".
 */
export type ApiLiteral = string | number | boolean | null | readonly unknown[] | { readonly [k: string]: unknown }

/**
 * A reference into the request context, by dotted path.
 *
 * Roots, and only these:
 *   input.<name>   — a declared parameter (query for GET, body field for POST)
 *   steps.<as>.…   — an earlier step's output
 *   caller.id | caller.username | caller.isOwner
 *                  — WHO is asking, as data. Never as authority (rule 4): the
 *                    tier gate has already run by the time any step sees this.
 *   now            — request timestamp, unix ms. Present so a spec is
 *                    deterministic under test: the executor injects it.
 *
 * A path that resolves to nothing yields `undefined`, and an op that needed it
 * fails the request rather than substituting a default — silently computing on
 * a missing value is how a published endpoint starts returning confident
 * nonsense.
 */
export interface ApiRef {
  $ref: string
}

export type ApiValue = ApiLiteral | ApiRef

export function isRef(value: unknown): value is ApiRef {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as ApiRef).$ref === 'string'
}

const REF_ROOTS = new Set(['input', 'steps', 'caller', 'now'])
/** Path segments: an identifier or an array index. No wildcards, no globs, no
 *  `..` — a ref addresses one place. */
const REF_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$|^\d+$/

export function parseRefPath(path: string): string[] | null {
  const segments = path.split('.')
  if (!segments.length || segments.length > MAX_REF_DEPTH) return null
  const [root] = segments
  if (!root || !REF_ROOTS.has(root)) return null
  if (root === 'now' && segments.length !== 1) return null
  for (const s of segments) {
    if (!REF_SEGMENT_RE.test(s)) return null
  }
  return segments
}

// ─────────────────────────────────────────────────────────────────────────────
// Parameters.
// ─────────────────────────────────────────────────────────────────────────────

export const API_PARAM_TYPES = ['string', 'number', 'boolean'] as const
export type WidgetApiParamType = (typeof API_PARAM_TYPES)[number]

/**
 * One declared input.
 *
 * `in` is derived, not authored: a GET takes its inputs from the query string, a
 * POST from the JSON body. Keeping it implicit removes a whole class of spec
 * where a GET declares a body parameter that can never arrive.
 *
 * `enum` is the same instrument the data feed uses: when present, a value
 * outside it is a 404 — indistinguishable from an endpoint that does not exist,
 * because whether a particular symbol is published is itself information.
 */
export interface WidgetApiParam {
  name: string
  type: WidgetApiParamType
  required?: boolean
  /** Closed set of accepted values. Absent = any value of `type`. */
  enum?: Array<string | number | boolean>
  /** Applied when the param is absent and not required. */
  default?: string | number | boolean
  description?: string
  /** Longest accepted string. Ignored for non-string params. Capped at
   *  MAX_LITERAL_CHARS regardless of what the spec asks for. */
  maxLength?: number
}

// ─────────────────────────────────────────────────────────────────────────────
// Transform pipeline: the pure half of the language.
// ─────────────────────────────────────────────────────────────────────────────

export const COMPARISONS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'exists'] as const
export type ApiComparison = (typeof COMPARISONS)[number]

/** A predicate over one field of a row. Deliberately not composable into
 *  arbitrary boolean algebra: a list of these is ANDed, which covers what
 *  filters are actually for and keeps the evaluator total. */
export interface ApiPredicate {
  field: string
  op: ApiComparison
  value?: ApiValue
}

export const TRANSFORM_OPS = [
  'pick',
  'rename',
  'compute',
  'filter',
  'sort',
  'limit',
  'slice',
  'first',
  'last',
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'unique',
  'flatten',
  'wrap',
  'concat'
] as const
export type ApiTransformKind = (typeof TRANSFORM_OPS)[number]

/**
 * One step of a pipeline. Each takes the running value and returns a new one;
 * none reaches outside the value it was given.
 *
 * `compute` is the only op that writes a NEW field, and it may only write a
 * literal or a ref — never an expression. `concat` joins strings from refs with
 * a literal separator, which is what an author reaches for when they would
 * otherwise want interpolation; it exists so that want has a bounded answer.
 */
export type ApiTransform =
  | { op: 'pick'; fields: string[] }
  | { op: 'rename'; from: string; to: string }
  | { op: 'compute'; field: string; value: ApiValue }
  | { op: 'filter'; where: ApiPredicate[] }
  | { op: 'sort'; by: string; dir?: 'asc' | 'desc' }
  | { op: 'limit'; count: number }
  | { op: 'slice'; start: number; end?: number }
  | { op: 'first' }
  | { op: 'last' }
  | { op: 'count' }
  | { op: 'sum'; field: string }
  | { op: 'avg'; field: string }
  | { op: 'min'; field: string }
  | { op: 'max'; field: string }
  | { op: 'unique'; field?: string }
  | { op: 'flatten' }
  | { op: 'wrap'; field: string }
  | { op: 'concat'; parts: ApiValue[]; separator?: string }

// ─────────────────────────────────────────────────────────────────────────────
// Steps: the impure half. Four kinds, and that is the whole list.
// ─────────────────────────────────────────────────────────────────────────────

export const STEP_OPS = ['venue', 'http', 'records.query', 'records.put', 'records.delete', 'transform'] as const
export type ApiStepOp = (typeof STEP_OPS)[number]

/**
 * Read a connected venue with the OWNER'S credential.
 *
 * `method` is checked against PUBLISHABLE_DATA_METHODS, so the thirteen-plus
 * safe reads are reachable and nothing else is — a spec cannot name `order` any
 * more than a data feed can. `connection` names one of the owner's stored
 * connections and is resolved server-side from the endpoint row; it never
 * appears in a URL and never travels to a caller (the same rule
 * widget_data_feed_info enforces for feeds).
 *
 * This is the step that makes the feature worth building: the consumer holds no
 * key, the author's key never leaves the server, and only the response shape the
 * author published comes back.
 */
export interface ApiVenueStep {
  op: 'venue'
  /** Name this step's output is bound to, for `steps.<as>` refs. */
  as: string
  method: PublishableDataMethod
  venue: string
  /** Which of the owner's connections. Omitted = the owner's default for that
   *  venue, resolved at publish and frozen into the endpoint row. */
  connection?: string
  params?: Record<string, ApiValue>
}

/**
 * Fetch a public https endpoint through the same SSRF boundary ctx.data.http()
 * uses.
 *
 * `url` IS A LITERAL, and that is the whole security property of this step.
 * Making it an ApiValue — so an author could write `{ $ref: 'input.target' }` —
 * turns a tier-`public` endpoint into a fully generic open proxy on Nexow's
 * egress IP: traffic laundering, third-party IP-ban evasion, and our address in
 * somebody else's abuse report. parseOpenHttpUrl blocks loopback and the private
 * ranges, and the executor blocks our own origin; neither blocks "any host on
 * the internet", because for ctx.data.http() — which runs in the caller's own
 * browser session, at their own request — that was never the threat.
 *
 * The author fixes the HOST and PATH; only `query` varies, so a caller can
 * parameterize the request without choosing where it goes.
 */
export interface ApiHttpStep {
  op: 'http'
  as: string
  /** Absolute https URL. A literal — never a ref. */
  url: string
  /** Appended to the URL's query string. Values may be refs; keys may not. */
  query?: Record<string, ApiValue>
  method?: 'GET' | 'POST'
  /** Sent to the host the author fixed above, so this may vary freely. */
  body?: ApiValue
  headers?: Record<string, ApiValue>
  cacheSeconds?: number
}

/** Read the widget's own records — the rows its POST endpoints wrote. Scoped to
 *  one lineage and one named collection; there is no cross-widget read. */
export interface ApiRecordsQueryStep {
  op: 'records.query'
  as: string
  collection: string
  where?: ApiPredicate[]
  sort?: { by: string; dir?: 'asc' | 'desc' }
  limit?: number
  /** Restrict to rows this caller wrote. The only way a spec can express "my
   *  submissions" without inventing an ownership convention in userland. */
  mine?: boolean
}

/**
 * Write a record. The write half of the feature.
 *
 * `id` present = upsert that key; absent = append with a generated id. The
 * executor stamps `_by` (caller id or null) and `_at` on every row regardless of
 * what the spec says, so provenance cannot be forged by a spec that computes its
 * own — and so a `mine` query has something trustworthy to filter on.
 */
export interface ApiRecordsPutStep {
  op: 'records.put'
  as: string
  collection: string
  id?: ApiValue
  data: ApiValue
}

/** Delete a record. Owner-tier endpoints only — enforced in validateApiSpec,
 *  because a destructive step behind a public endpoint is not a configuration
 *  mistake anyone should be able to make. */
export interface ApiRecordsDeleteStep {
  op: 'records.delete'
  as: string
  collection: string
  id: ApiValue
}

export interface ApiTransformStep {
  op: 'transform'
  as: string
  /** What to transform: a ref, or a literal to build from. */
  from: ApiValue
  pipeline: ApiTransform[]
}

export type WidgetApiStep =
  | ApiVenueStep
  | ApiHttpStep
  | ApiRecordsQueryStep
  | ApiRecordsPutStep
  | ApiRecordsDeleteStep
  | ApiTransformStep

// ─────────────────────────────────────────────────────────────────────────────
// Endpoints, controllers, the spec.
// ─────────────────────────────────────────────────────────────────────────────

export interface WidgetApiEndpoint {
  /** URL segment, unique within its controller. */
  name: string
  method: 'GET' | 'POST'
  auth: WidgetApiAuth
  /** Only with auth 'user'. Narrows to the owner's graph. */
  audience?: WidgetApiAudience
  /** Only with audience 'friend_tag'. */
  audienceTag?: string
  summary?: string
  description?: string
  params?: WidgetApiParam[]
  steps: WidgetApiStep[]
  /** Which step's output is the response body. Defaults to the last step. */
  respond?: string
  /** GET only. 0 = never cached. A public GET with a ttl is served from the
   *  shared cache and edge-cacheable for what remains of it. */
  ttlSeconds?: number
}

export interface WidgetApiController {
  name: string
  summary?: string
  endpoints: WidgetApiEndpoint[]
}

export interface WidgetApiSpec {
  /** Contract version of this document's own shape. */
  version: 1
  /** URL segment for the whole API, unique per owner. Defaults at publish to the
   *  widget's short lineage id. */
  slug?: string
  title?: string
  description?: string
  /** Widget-wide floor on every endpoint's tier (see effectiveAuth). */
  minimumAuth?: WidgetApiAuth
  controllers: WidgetApiController[]
}
