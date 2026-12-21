// THE APP MANIFEST — `app.json` at the root of an app widget's tree.
//
// A widget becomes an app the moment its tree carries this file and a `backend/index.js`.
// The manifest is the CONTRACT between the three parties that never share code at runtime:
// the sandboxed frontend (which may only reach the backend through ctx.backend.call and the
// collections/channels declared here), the Nitro host (which deploys the backend, enforces
// every grant on every `_wa/*` call, and schedules the jobs), and the user Worker that runs
// the backend (which reads it from an env binding to build its ctx). Everything a reviewer
// wants to know about what a backend may touch — hosts, connections, AI, money, who may
// read which rows — is answerable by READING this document, which is the same property
// the declarative widget API spec (~/widgets/apiSpec.ts) was built around.
//
// Pure leaf: no Nuxt, no DOM, no imports beyond ~/widgets/files. Validation is hand-rolled
// and TOTAL (never throws, reports every issue) in the house style of validateApiSpec.
// The runtime prelude (server/widgetApps/prelude) is plain ESM and does NOT import this
// module; it trusts the manifest the host validated and bound.

import { BACKEND_DIR, BACKEND_ENTRY, MANIFEST_PATH, isBackendPath, type WidgetFile } from '~/widgets/files'

// ── bounds (mirrored by SQL checks in 0166_widget_apps.sql) ───────────────────

export const MAX_API_ROUTES = 32
export const MAX_JOBS = 8
export const MAX_EVENTS = 16
export const MAX_TOOLS = 12
export const MAX_COLLECTIONS = 16
export const MAX_CHANNELS = 8
export const MAX_SECRETS = 16
export const MAX_EGRESS_HOSTS = 16
export const MAX_CONNECTIONS = 16
/** Declared agents per app — the Copilot crew's lane cap (MAX_CREW). */
export const MAX_AGENTS = 8
/** One agent's instructions. The whole manifest is MAX_MANIFEST_BYTES, so a team of eight
 *  long briefs runs into that first; this bounds a single runaway one. */
export const MAX_AGENT_INSTRUCTIONS = 6000
export const MAX_MANIFEST_BYTES = 32 * 1024
export const MAX_BACKEND_FILES = 16
/** Half of MAX_TREE_CHARS: the backend is uploaded as modules of a Worker script, and the
 *  frontend still needs room in the same version doc. */
export const MAX_BACKEND_CHARS = 150_000
/** A job handler's wall clock, and the hard ceiling an author may raise it to. api/event/tool
 *  invocations get STEP_BUDGET (20 s, the widget-API parity) and cannot be raised. */
export const DEFAULT_JOB_TIMEOUT_MS = 30_000
export const MAX_JOB_TIMEOUT_MS = 60_000
export const DEFAULT_AI_MAX_ROUNDS = 8
export const MAX_AI_MAX_ROUNDS = 12
/** The AI-tab connections `ctx.ai.chat({ provider })` may spend — the deployer's
 *  OWN model keys (server/utils/aiProviderChat.ts serves exactly these ids). */
export const AI_CHAT_PROVIDER_IDS = ['openai', 'gemini', 'xai', 'deepseek', 'kimi', 'openrouter'] as const
/** Every own-key provider `permissions.ai.providers` may list: the chat ones, plus Claude
 *  (an agent's `anthropic:<model>`). */
export const AI_PROVIDER_IDS = [...AI_CHAT_PROVIDER_IDS, 'anthropic'] as const
export const MAX_TTL_SECONDS = 3600
export const MAX_NAME_LEN = 48

// ── shapes ───────────────────────────────────────────────────────────────────

export const API_METHODS = ['GET', 'POST'] as const
export type ApiMethod = (typeof API_METHODS)[number]

/** Who may call a route. Ordered: owner ⊃ member ⊃ user ⊃ public. `member` is an active row
 *  in the app's own membership; `user` is any signed-in Nexow account. */
export const ROUTE_AUTH = ['public', 'user', 'member', 'owner'] as const
export type RouteAuth = (typeof ROUTE_AUTH)[number]

/** Who may READ a collection through the frontend's ctx.db.query. Writes are always and only
 *  the backend's — there is no client write path, which is what makes a collection a
 *  database and not a shared board. */
export const COLLECTION_READ = ['backend', 'members', 'public'] as const
export type CollectionRead = (typeof COLLECTION_READ)[number]

export const FIELD_TYPES = ['string', 'number', 'boolean', 'json'] as const
export type FieldType = (typeof FIELD_TYPES)[number]

export const JOIN_MODES = ['open', 'approval', 'invite', 'closed'] as const
export type JoinMode = (typeof JOIN_MODES)[number]

export const CHANNEL_SUBSCRIBE = ['public', 'members'] as const
export const CHANNEL_PUBLISH = ['backend', 'members'] as const
export type ChannelSubscribe = (typeof CHANNEL_SUBSCRIBE)[number]
export type ChannelPublish = (typeof CHANNEL_PUBLISH)[number]

export interface ApiRouteSpec {
  method: ApiMethod
  auth: RouteAuth
  /** Response cache for ANONYMOUS public GETs only; a caller-dependent answer is never
   *  cached (the widget-API lesson, rule 3). */
  ttlSeconds?: number
}

export interface JobSpec {
  /** `^\d+[mhd]$` — see scheduleToMs. Plan tiers impose a floor at deploy time. */
  schedule: string
  timeoutMs?: number
}

export interface ToolSpec {
  description: string
  /** Field → type, the one-level input schema handed to the model. */
  input?: Record<string, FieldType>
}

export interface CollectionSpec {
  read: CollectionRead
  schema?: Record<string, FieldType>
}

export interface ChannelSpec {
  subscribe: ChannelSubscribe
  publish: ChannelPublish
}

export interface AiPermission {
  models?: string[]
  webSearch?: boolean
  maxRounds?: number
  /** The deployer's own model keys `ctx.ai.chat({ provider })` may spend (AI-tab
   *  connection venue ids). Unlisted, a provider call is refused — declare before
   *  use, like `connections`. */
  providers?: string[]
}

export interface WalletPermission {
  /** The Solana address payments to this app are verified AGAINST. */
  receive: string
}

export interface TradingPermission {
  unattended: boolean
  maxOrdersPerRun?: number
}

export interface AppPermissions {
  /** Hostnames `ctx.http` may reach. Exact hosts, https only, no wildcards, no IPs. */
  egress?: string[]
  /** The deployer's connection ids `ctx.connections` may open. */
  connections?: string[]
  ai?: false | AiPermission
  notify?: boolean
  wallet?: WalletPermission
  trading?: TradingPermission
}

/** The built-in tool sets an agent may hold (served by the host's data executor over the
 *  deployer's connections). Anything else in `tools` names a declared `tools.*` handler. */
export const AGENT_TOOL_SETS = ['market', 'account', 'db', 'trading', 'github'] as const
export type AgentToolSet = (typeof AGENT_TOOL_SETS)[number]

/**
 * A named agent the PLATFORM runs — identity, brief, tools and memory declared as data, so
 * the host can schedule it, show it in the widget's Agents tab, keep its memory and its run
 * history, and let its siblings consult it. Backend code may still drive one by name with
 * `ctx.ai.agent({ agent: '<key>' })`.
 */
export interface AgentSpec {
  /** Display name; the key when absent. */
  name?: string
  instructions: string
  model?: string
  /** Built-in sets (AGENT_TOOL_SETS) and/or declared `tools.*` names. */
  tools?: string[]
  /** Runs on its own on this interval; absent = only when asked (Run now, code, a consult). */
  schedule?: string
  /** Sibling agents this one may ask, each offered to it as a `consult_<key>` tool. A
   *  consulted agent answers with its own brief and read tools only: it never trades and
   *  never consults further, so one run is one order budget and one level deep. */
  consults?: string[]
  /** Which declared connection serves the `account`/`trading` sets, the `db` set and the
   *  `github` set. */
  connections?: { broker?: string; db?: string; github?: string }
  /** Keep a memory between runs (default true). */
  memory?: boolean
  maxRounds?: number
}

/** Ceiling on unattended orders per agent run (permissions.trading.maxOrdersPerRun is 1..this).
 *  Lives in this pure leaf so a client reading it never pulls in the agents runtime. */
export const MAX_ORDERS_PER_RUN = 5

/** A scheduled agent's row in widget_app_jobs. `:` is outside NAME_RE, so it can never
 *  collide with a declared job. */
export const AGENT_JOB_PREFIX = 'agent:'
export function agentJobName(key: string): string {
  return `${AGENT_JOB_PREFIX}${key}`
}
/** The agent key of an agent job row, or null for a declared job. */
export function agentOfJob(name: string): string | null {
  return name.startsWith(AGENT_JOB_PREFIX) ? name.slice(AGENT_JOB_PREFIX.length) : null
}

/** Can anything in this app place orders unattended? Then it waits for the owner's
 *  auto-trade consent (the trade & risk warning) before it may. */
export function manifestTrades(manifest: Pick<AppManifest, 'permissions'> | null | undefined): boolean {
  return manifest?.permissions?.trading?.unattended === true
}

export function agentDisplayName(key: string, spec: AgentSpec): string {
  return spec.name?.trim() || key
}

/** A job row's name as the owner reads it: a scheduled agent by its agent's name. */
export function heldJobName(job: string, manifest: Pick<AppManifest, 'agents'> | null | undefined): string {
  const key = agentOfJob(job)
  if (key === null) return job
  const spec = manifest?.agents?.[key]
  return spec ? agentDisplayName(key, spec) : key
}

export interface AppLegacy {
  kind: 'bot' | 'agent'
  id: string
  [key: string]: unknown
}

export interface AppManifest {
  version: 1
  slug: string
  name: string
  api?: Record<string, ApiRouteSpec>
  /** Explicit opt-in: a read-only GET returning {glance, sourceUpdatedAt}. */
  nativeGlance?: { route: string; minIntervalSeconds?: number }
  jobs?: Record<string, JobSpec>
  /** Event names the backend handles: lifecycle events (`member.joined`, `payment.verified`,
   *  `install`) and widget-bus topics it is wired to. */
  events?: string[]
  tools?: Record<string, ToolSpec>
  agents?: Record<string, AgentSpec>
  collections?: Record<string, CollectionSpec>
  membership?: { join: JoinMode }
  channels?: Record<string, ChannelSpec>
  permissions?: AppPermissions
  /** Names only. Values live in widget_app_secrets and are bound at deploy time. */
  secrets?: string[]
  /** Converter provenance (a bot or agent this app was generated from). */
  legacy?: AppLegacy
}

/** Reserved collection names the host uses for its own bookkeeping (ctx.state lives in
 *  `_state`). The Data tab hides the `_` prefix and the validator refuses it. */
export const RESERVED_COLLECTION_PREFIX = '_'
export const STATE_COLLECTION = '_state'
/** Each declared agent's memory, one row per agent key (see AgentSpec.memory). */
export const AGENT_MEMORY_COLLECTION = '_agents'
/** The host's own channel: a "rows changed" ping for the Data tab. NAME_RE refuses a
 *  leading `_`, so no author can declare it, and CHANNEL_RE in bridgeReplies refuses it,
 *  so no widget can open it. */
export const ROWS_PING_CHANNEL = '_rows'

// ── identifiers ──────────────────────────────────────────────────────────────

/** url-safe, lowercase, dashes: slugs and route names become path segments. */
export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/
export const SLUG_MAX_CHARS = 48
/** jobs, tools, collections, channels: lowercase identifiers, `_` and `-` allowed. */
export const NAME_RE = /^[a-z0-9]([a-z0-9_-]{0,46}[a-z0-9])?$/
/** events: lifecycle names (`member.joined`) and bus topics (`bot:1234`, `app:slug:event`). */
export const EVENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
export const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
export const SECRET_RE = /^[A-Z][A-Z0-9_]{0,63}$/
/** Hostnames only: at least one dot, alphabetic TLD (which also excludes IPv4 literals),
 *  no wildcard, no port, no scheme. */
export const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/
/** base58, the length range of a Solana public key. */
export const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Names a secret binding may not take: they would shadow the prelude's own bindings. */
const RESERVED_SECRET_PREFIXES = ['WA_', 'NEXOW']

// ── scheduling ───────────────────────────────────────────────────────────────

const INTERVAL_UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Parse an interval schedule ('1m' '15m' '1h' '4h' '1d') to milliseconds, or null when
 *  malformed. The same grammar bots used; the sweep runs once a minute, so one minute is the
 *  effective floor and cron syntax is deliberately not accepted. */
export function scheduleToMs(schedule: string): number | null {
  if (typeof schedule !== 'string') return null
  const m = /^(\d+)\s*([mhd])$/.exec(schedule.trim())
  if (!m) return null
  const n = Number(m[1])
  const unit = INTERVAL_UNITS[m[2]!]
  if (!n || !unit) return null
  return n * unit
}

// ── validation ───────────────────────────────────────────────────────────────

export interface ManifestIssue {
  at: string
  message: string
}

export type ManifestValidation =
  | { ok: true; manifest: AppManifest; issues: [] }
  | { ok: false; manifest?: undefined; issues: ManifestIssue[] }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function isIn<T extends readonly string[]>(list: T, v: unknown): v is T[number] {
  return typeof v === 'string' && (list as readonly string[]).includes(v)
}

/** Validate a `Record<name, spec>` block: shape, count, name grammar, then each value. */
/** The nearest valid name to a rejected one, so the message says what to write instead. */
function suggestName(key: string): string {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 48)
  return s || 'my-route'
}

function checkNamedMap(
  value: unknown,
  at: string,
  issues: ManifestIssue[],
  opts: { max: number; nameRe: RegExp; what: string },
  each: (spec: Record<string, unknown>, at: string) => void
): void {
  if (value === undefined) return
  if (!isPlainObject(value)) {
    issues.push({ at, message: `${at} must be an object keyed by ${opts.what} name` })
    return
  }
  const keys = Object.keys(value)
  if (keys.length > opts.max) issues.push({ at, message: `at most ${opts.max} ${opts.what}s` })
  for (const key of keys) {
    const here = `${at}.${key}`
    if (!opts.nameRe.test(key) || key.length > MAX_NAME_LEN) {
      issues.push({ at: here, message: `'${key}' is not a valid ${opts.what} name: use lowercase letters, digits and dashes${opts.nameRe === NAME_RE ? ' or underscores' : ''}, starting and ending with a letter or digit (e.g. '${suggestName(key)}')` })
      continue
    }
    const spec = value[key]
    if (!isPlainObject(spec)) {
      issues.push({ at: here, message: `${opts.what} '${key}' must be an object` })
      continue
    }
    each(spec, here)
  }
}

function checkFieldMap(value: unknown, at: string, issues: ManifestIssue[]): void {
  if (value === undefined) return
  if (!isPlainObject(value)) {
    issues.push({ at, message: `${at} must map field names to types` })
    return
  }
  for (const [field, type] of Object.entries(value)) {
    if (!FIELD_RE.test(field)) issues.push({ at: `${at}.${field}`, message: `'${field}' is not a valid field name` })
    if (!isIn(FIELD_TYPES, type)) {
      issues.push({ at: `${at}.${field}`, message: `type must be one of ${FIELD_TYPES.join(', ')}` })
    }
  }
}

function checkStringList(
  value: unknown,
  at: string,
  issues: ManifestIssue[],
  opts: { max: number; test: (s: string) => boolean; what: string }
): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    issues.push({ at, message: `${at} must be a list` })
    return []
  }
  if (value.length > opts.max) issues.push({ at, message: `at most ${opts.max} ${opts.what}` })
  const seen = new Set<string>()
  const out: string[] = []
  value.forEach((v, i) => {
    if (typeof v !== 'string' || !opts.test(v)) {
      issues.push({ at: `${at}.${i}`, message: `'${String(v)}' is not a valid ${opts.what.replace(/s$/, '')}` })
      return
    }
    if (seen.has(v)) {
      issues.push({ at: `${at}.${i}`, message: `duplicate '${v}'` })
      return
    }
    seen.add(v)
    out.push(v)
  })
  return out
}

function checkPermissions(raw: unknown, issues: ManifestIssue[]): void {
  if (raw === undefined) return
  const at = 'permissions'
  if (!isPlainObject(raw)) {
    issues.push({ at, message: 'permissions must be an object' })
    return
  }
  checkStringList(raw.egress, `${at}.egress`, issues, {
    max: MAX_EGRESS_HOSTS,
    what: 'egress hosts',
    test: (h) => HOST_RE.test(h)
  })
  checkStringList(raw.connections, `${at}.connections`, issues, {
    max: MAX_CONNECTIONS,
    what: 'connection ids',
    test: (id) => id.length > 0 && id.length <= 120
  })
  if (raw.ai !== undefined && raw.ai !== false) {
    if (!isPlainObject(raw.ai)) {
      issues.push({ at: `${at}.ai`, message: 'ai must be false or an object' })
    } else {
      checkStringList(raw.ai.models, `${at}.ai.models`, issues, {
        max: 8,
        what: 'model ids',
        test: (m) => MODEL_RE.test(m)
      })
      checkStringList(raw.ai.providers, `${at}.ai.providers`, issues, {
        max: AI_PROVIDER_IDS.length,
        what: 'AI providers',
        test: (p) => (AI_PROVIDER_IDS as readonly string[]).includes(p)
      })
      if (raw.ai.webSearch !== undefined && typeof raw.ai.webSearch !== 'boolean') {
        issues.push({ at: `${at}.ai.webSearch`, message: 'webSearch must be a boolean' })
      }
      const rounds = raw.ai.maxRounds
      if (rounds !== undefined && (!Number.isInteger(rounds) || (rounds as number) < 1 || (rounds as number) > MAX_AI_MAX_ROUNDS)) {
        issues.push({ at: `${at}.ai.maxRounds`, message: `maxRounds must be an integer between 1 and ${MAX_AI_MAX_ROUNDS}` })
      }
    }
  }
  if (raw.notify !== undefined && typeof raw.notify !== 'boolean') {
    issues.push({ at: `${at}.notify`, message: 'notify must be a boolean' })
  }
  if (raw.wallet !== undefined) {
    if (!isPlainObject(raw.wallet) || typeof raw.wallet.receive !== 'string' || !SOLANA_ADDRESS_RE.test(raw.wallet.receive)) {
      issues.push({ at: `${at}.wallet`, message: 'wallet.receive must be a Solana address' })
    }
  }
  if (raw.trading !== undefined) {
    if (!isPlainObject(raw.trading) || typeof raw.trading.unattended !== 'boolean') {
      issues.push({ at: `${at}.trading`, message: 'trading.unattended must be a boolean' })
    } else {
      const n = raw.trading.maxOrdersPerRun
      if (n !== undefined && (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_ORDERS_PER_RUN)) {
        issues.push({ at: `${at}.trading.maxOrdersPerRun`, message: `maxOrdersPerRun must be an integer between 1 and ${MAX_ORDERS_PER_RUN}` })
      }
    }
  }
}

/** A catalog slug (`vendor/model`), an own-key ref (`<provider>:<model>`) or a legacy id. */
const MODEL_RE = /^[a-z0-9][a-z0-9._:/-]{1,127}$/

/** The `agents` block, with the grants each agent's tools need. */
function checkAgents(raw: Record<string, unknown>, issues: ManifestIssue[]): void {
  const agents = raw.agents
  const perms = isPlainObject(raw.permissions) ? raw.permissions : {}
  const ai = isPlainObject(perms.ai) ? perms.ai : null
  const models = ai && Array.isArray(ai.models) ? (ai.models as unknown[]) : null
  const declaredTools = isPlainObject(raw.tools) ? new Set(Object.keys(raw.tools)) : new Set<string>()
  const connections = Array.isArray(perms.connections) ? (perms.connections as unknown[]) : []
  const trading = isPlainObject(perms.trading) && perms.trading.unattended === true
  const siblings = isPlainObject(agents) ? new Set(Object.keys(agents)) : new Set<string>()

  checkNamedMap(agents, 'agents', issues, { max: MAX_AGENTS, nameRe: NAME_RE, what: 'agent' }, (spec, at) => {
    const key = at.slice('agents.'.length)
    if (spec.name !== undefined && (typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 80)) {
      issues.push({ at: `${at}.name`, message: 'name must be a non-empty string of at most 80 characters' })
    }
    if (typeof spec.instructions !== 'string' || !spec.instructions.trim() || spec.instructions.length > MAX_AGENT_INSTRUCTIONS) {
      issues.push({ at: `${at}.instructions`, message: `an agent needs instructions of at most ${MAX_AGENT_INSTRUCTIONS} characters` })
    }
    if (spec.model !== undefined) {
      if (typeof spec.model !== 'string' || !MODEL_RE.test(spec.model)) issues.push({ at: `${at}.model`, message: 'model must be a model id' })
      else if (models && !models.includes(spec.model)) issues.push({ at: `${at}.model`, message: `model '${spec.model}' is not in permissions.ai.models` })
    }
    const tools = checkStringList(spec.tools, `${at}.tools`, issues, {
      max: AGENT_TOOL_SETS.length + MAX_TOOLS,
      what: 'tools',
      test: (t) => (AGENT_TOOL_SETS as readonly string[]).includes(t) || declaredTools.has(t)
    })
    if (spec.schedule !== undefined && (typeof spec.schedule !== 'string' || scheduleToMs(spec.schedule) === null)) {
      issues.push({ at: `${at}.schedule`, message: "schedule must be an interval like '15m', '1h' or '1d'" })
    }
    checkStringList(spec.consults, `${at}.consults`, issues, {
      max: MAX_AGENTS - 1,
      what: 'agents',
      test: (a) => a !== key && siblings.has(a)
    })
    let broker: unknown
    let db: unknown
    let github: unknown
    if (spec.connections !== undefined) {
      if (!isPlainObject(spec.connections) || Object.keys(spec.connections).some((k) => k !== 'broker' && k !== 'db' && k !== 'github')) {
        issues.push({ at: `${at}.connections`, message: 'connections must be { broker?, db?, github? }' })
      } else {
        ({ broker, db, github } = spec.connections)
        for (const [k, id] of [['broker', broker], ['db', db], ['github', github]] as const) {
          if (id !== undefined && (typeof id !== 'string' || !connections.includes(id))) {
            issues.push({ at: `${at}.connections.${k}`, message: `'${String(id)}' is not declared in permissions.connections` })
          }
        }
      }
    }
    if ((tools.includes('account') || tools.includes('trading')) && broker === undefined) {
      issues.push({ at: `${at}.connections.broker`, message: "the 'account' and 'trading' tools need connections.broker" })
    }
    if (tools.includes('db') && db === undefined) issues.push({ at: `${at}.connections.db`, message: "the 'db' tools need connections.db" })
    if (tools.includes('github') && github === undefined) issues.push({ at: `${at}.connections.github`, message: "the 'github' tools need connections.github" })
    if (tools.includes('trading') && !trading) {
      issues.push({ at: `${at}.tools`, message: "the 'trading' tools need permissions.trading.unattended: true" })
    }
    if (spec.memory !== undefined && typeof spec.memory !== 'boolean') issues.push({ at: `${at}.memory`, message: 'memory must be a boolean' })
    const rounds = spec.maxRounds
    if (rounds !== undefined && (!Number.isInteger(rounds) || (rounds as number) < 1 || (rounds as number) > MAX_AI_MAX_ROUNDS)) {
      issues.push({ at: `${at}.maxRounds`, message: `maxRounds must be an integer between 1 and ${MAX_AI_MAX_ROUNDS}` })
    }
  })

  if (siblings.size && !ai) issues.push({ at: 'agents', message: 'agents run on AI — declare permissions.ai' })
}

/**
 * Validate a parsed manifest value.
 *
 * Total and exhaustive: it never throws and reports every problem it found, because the
 * caller is either an author looking at an editor strip or a model repairing its own
 * output, and both do better with the whole list. Unknown top-level keys are refused —
 * a misspelt `permisions` must not silently grant nothing.
 */
export function validateManifest(raw: unknown): ManifestValidation {
  const issues: ManifestIssue[] = []
  if (!isPlainObject(raw)) return { ok: false, issues: [{ at: '', message: 'app.json must be a JSON object' }] }

  const known = new Set([
    'version', 'slug', 'name', 'api', 'jobs', 'events', 'tools', 'agents', 'collections', 'membership',
    'channels', 'permissions', 'secrets', 'legacy', 'nativeGlance'
  ])
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) issues.push({ at: key, message: `unknown key '${key}'` })
  }

  if (raw.version !== 1) issues.push({ at: 'version', message: 'version must be 1' })
  if (typeof raw.slug !== 'string' || !SLUG_RE.test(raw.slug)) {
    issues.push({ at: 'slug', message: 'slug must be lowercase letters, digits and dashes (2-48 chars)' })
  }
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 80) {
    issues.push({ at: 'name', message: 'name must be a non-empty string of at most 80 characters' })
  }

  checkNamedMap(raw.api, 'api', issues, { max: MAX_API_ROUTES, nameRe: SLUG_RE, what: 'route' }, (spec, at) => {
    if (!isIn(API_METHODS, spec.method)) issues.push({ at: `${at}.method`, message: `method must be one of ${API_METHODS.join(', ')}` })
    if (!isIn(ROUTE_AUTH, spec.auth)) issues.push({ at: `${at}.auth`, message: `auth must be one of ${ROUTE_AUTH.join(', ')}` })
    const ttl = spec.ttlSeconds
    if (ttl !== undefined) {
      if (!Number.isInteger(ttl) || (ttl as number) < 0 || (ttl as number) > MAX_TTL_SECONDS) {
        issues.push({ at: `${at}.ttlSeconds`, message: `ttlSeconds must be an integer between 0 and ${MAX_TTL_SECONDS}` })
      } else if ((ttl as number) > 0 && (spec.method !== 'GET' || spec.auth !== 'public')) {
        // A cached answer is served to the next caller whoever they are. Only an answer
        // that never depended on the caller may be shared that way.
        issues.push({ at: `${at}.ttlSeconds`, message: 'only a public GET route may be cached' })
      }
    }
  })

  if (raw.nativeGlance !== undefined) {
    const spec = raw.nativeGlance
    if (!isPlainObject(spec) || typeof spec.route !== 'string' || !NAME_RE.test(spec.route)) {
      issues.push({at:'nativeGlance',message:'nativeGlance needs a named API route'})
    } else {
      const route = isPlainObject(raw.api) ? raw.api[spec.route] : null
      if (!isPlainObject(route) || route.method !== 'GET') issues.push({at:'nativeGlance.route',message:'nativeGlance must name a declared GET route'})
      const interval = spec.minIntervalSeconds
      if (interval !== undefined && (!Number.isInteger(interval) || Number(interval)<60 || Number(interval)>1800)) issues.push({at:'nativeGlance.minIntervalSeconds',message:'refresh interval must be 60 to 1800 seconds'})
      if (Object.keys(spec).some(key => !['route','minIntervalSeconds'].includes(key))) issues.push({at:'nativeGlance',message:'unknown nativeGlance option'})
    }
  }

  checkNamedMap(raw.jobs, 'jobs', issues, { max: MAX_JOBS, nameRe: NAME_RE, what: 'job' }, (spec, at) => {
    if (typeof spec.schedule !== 'string' || scheduleToMs(spec.schedule) === null) {
      issues.push({ at: `${at}.schedule`, message: "schedule must be an interval like '5m', '1h' or '1d'" })
    }
    const t = spec.timeoutMs
    if (t !== undefined && (!Number.isInteger(t) || (t as number) < 1000 || (t as number) > MAX_JOB_TIMEOUT_MS)) {
      issues.push({ at: `${at}.timeoutMs`, message: `timeoutMs must be an integer between 1000 and ${MAX_JOB_TIMEOUT_MS}` })
    }
  })

  checkStringList(raw.events, 'events', issues, { max: MAX_EVENTS, what: 'events', test: (e) => EVENT_RE.test(e) })

  checkNamedMap(raw.tools, 'tools', issues, { max: MAX_TOOLS, nameRe: NAME_RE, what: 'tool' }, (spec, at) => {
    if (typeof spec.description !== 'string' || !spec.description.trim() || spec.description.length > 400) {
      issues.push({ at: `${at}.description`, message: 'a tool needs a description of at most 400 characters' })
    }
    checkFieldMap(spec.input, `${at}.input`, issues)
  })

  checkAgents(raw, issues)

  checkNamedMap(raw.collections, 'collections', issues, { max: MAX_COLLECTIONS, nameRe: NAME_RE, what: 'collection' }, (spec, at) => {
    if (at.split('.').pop()!.startsWith(RESERVED_COLLECTION_PREFIX)) {
      issues.push({ at, message: `collection names starting with '${RESERVED_COLLECTION_PREFIX}' are reserved` })
    }
    if (!isIn(COLLECTION_READ, spec.read)) issues.push({ at: `${at}.read`, message: `read must be one of ${COLLECTION_READ.join(', ')}` })
    checkFieldMap(spec.schema, `${at}.schema`, issues)
  })

  if (raw.membership !== undefined) {
    if (!isPlainObject(raw.membership) || !isIn(JOIN_MODES, raw.membership.join)) {
      issues.push({ at: 'membership.join', message: `join must be one of ${JOIN_MODES.join(', ')}` })
    }
  }

  checkNamedMap(raw.channels, 'channels', issues, { max: MAX_CHANNELS, nameRe: NAME_RE, what: 'channel' }, (spec, at) => {
    if (!isIn(CHANNEL_SUBSCRIBE, spec.subscribe)) issues.push({ at: `${at}.subscribe`, message: `subscribe must be one of ${CHANNEL_SUBSCRIBE.join(', ')}` })
    if (!isIn(CHANNEL_PUBLISH, spec.publish)) issues.push({ at: `${at}.publish`, message: `publish must be one of ${CHANNEL_PUBLISH.join(', ')}` })
  })

  checkPermissions(raw.permissions, issues)

  checkStringList(raw.secrets, 'secrets', issues, {
    max: MAX_SECRETS,
    what: 'secret names',
    test: (s) => SECRET_RE.test(s) && !RESERVED_SECRET_PREFIXES.some((p) => s.startsWith(p))
  })

  if (raw.legacy !== undefined) {
    if (!isPlainObject(raw.legacy) || (raw.legacy.kind !== 'bot' && raw.legacy.kind !== 'agent') || typeof raw.legacy.id !== 'string' || !raw.legacy.id) {
      issues.push({ at: 'legacy', message: "legacy must be { kind: 'bot' | 'agent', id }" })
    }
  }

  // Cross-field rules — the grants a declared feature needs.
  const perms = isPlainObject(raw.permissions) ? raw.permissions : {}
  if (isPlainObject(raw.tools) && Object.keys(raw.tools).length && !(perms.ai && perms.ai !== false)) {
    issues.push({ at: 'tools', message: 'tools are only used by ctx.ai.agent — declare permissions.ai' })
  }
  if (isPlainObject(perms.trading) && perms.trading.unattended === true && !(Array.isArray(perms.connections) && perms.connections.length)) {
    issues.push({ at: 'permissions.trading', message: 'unattended trading needs a broker in permissions.connections' })
  }

  if (issues.length) return { ok: false, issues }
  return { ok: true, manifest: raw as unknown as AppManifest, issues: [] }
}

/** Parse the text of `app.json` and validate it. One call for the file-tool boundary, the
 *  deploy route and the Backend tab, so they cannot disagree about what a valid manifest is. */
export function parseManifest(text: string): ManifestValidation {
  if (typeof text !== 'string') return { ok: false, issues: [{ at: '', message: 'app.json is missing' }] }
  if (text.length > MAX_MANIFEST_BYTES) {
    return { ok: false, issues: [{ at: '', message: `app.json is too large (limit ${MAX_MANIFEST_BYTES} bytes)` }] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    return { ok: false, issues: [{ at: '', message: `app.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}` }] }
  }
  return validateManifest(parsed)
}

/** One line per issue, for a tool-result string or an editor strip. */
export function formatManifestIssues(issues: readonly ManifestIssue[]): string {
  return issues.map((i) => (i.at ? `${i.at}: ${i.message}` : i.message)).join('\n')
}

// ── manifest ↔ backend ───────────────────────────────────────────────────────

/** What the prelude reports for `describe`: the handler names the backend actually exports. */
export interface BackendExports {
  api: string[]
  jobs: string[]
  events: string[]
  tools: string[]
}

/**
 * Every declared route, job, event and tool must have a handler; a handler without a
 * declaration is harmless (it is simply unreachable) and reported as a hint. Run against
 * the prelude's `describe` answer at deploy time — static scanning of `export default {…}`
 * would be a guess.
 */
export function lintManifestAgainstExports(manifest: AppManifest, exports: BackendExports): string[] {
  const issues: string[] = []
  const check = (kind: keyof BackendExports, declared: string[]) => {
    const have = new Set(exports[kind] ?? [])
    for (const name of declared) {
      if (!have.has(name)) issues.push(`app.json declares ${kind.replace(/s$/, '')} '${name}' but ${BACKEND_ENTRY} exports no ${kind}.${name} handler`)
    }
  }
  check('api', Object.keys(manifest.api ?? {}))
  check('jobs', Object.keys(manifest.jobs ?? {}))
  check('events', manifest.events ?? [])
  check('tools', Object.keys(manifest.tools ?? {}))
  return issues
}

/** Why a backend tree cannot be deployed, or null when it can. Complements validateFiles
 *  (which bounds the whole tree) with the backend-specific caps. */
export function validateBackendFiles(files: readonly WidgetFile[]): string | null {
  const backend = files.filter((f) => isBackendPath(f.path))
  if (!backend.some((f) => f.path === BACKEND_ENTRY)) {
    return `An app widget needs a ${BACKEND_ENTRY} entry — the module that exports its api/jobs/events/tools.`
  }
  if (backend.length > MAX_BACKEND_FILES) return `Too many backend files (${backend.length}, limit ${MAX_BACKEND_FILES}).`
  for (const f of backend) {
    if (!f.path.endsWith('.js')) {
      return `${f.path}: only .js modules may live under ${BACKEND_DIR}/ (data belongs in a collection, docs under docs/).`
    }
  }
  const size = backend.reduce((n, f) => n + f.code.length, 0)
  if (size > MAX_BACKEND_CHARS) return `The backend is too large (${size} characters, limit ${MAX_BACKEND_CHARS}).`
  return null
}

/** The manifest file of a tree, if any. */
export function manifestFile(files: readonly WidgetFile[]): WidgetFile | null {
  return files.find((f) => f.path === MANIFEST_PATH) ?? null
}
