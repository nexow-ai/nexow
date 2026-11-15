// The backend `ctx` a widget app's server code receives — pure ESM, Web APIs only.
//
// This file runs in two very different places and must stay portable between them:
// inside a Cloudflare user Worker (Workers for Platforms, NO nodejs_compat — a
// `node:*` import fails the upload) and inside a Node worker_thread (the node engine
// used by `nuxt dev` and vitest). So: no imports at all, no `process`, no `Buffer`;
// only `fetch`, `URL`, `TextEncoder`, `atob` and friends.
//
// The prelude verifies NOTHING. The user Worker has no Supabase, Anthropic or vault
// access of its own; every Nexow-backed capability is a POST to an internal `_wa/*`
// route carrying the invocation token Nitro minted for this run. Nitro verifies the
// token, checks the manifest grants and acts under the deployer's account. What
// this module adds on top is a LOCAL check wherever a refusal is predictable from
// the manifest alone (undeclared secret, undeclared egress host, undeclared
// connection) — so the author reads a legible error naming the manifest field
// instead of a bare 403 from a route they never see.
//
// Everything a handler does is bounded here as well as server-side: a per-invocation
// call budget (the token's `b.calls`; the dispatcher's subRequests limit is the hard
// cap) and a log buffer capped in lines AND bytes (the run row stores it verbatim).

/** Max log lines kept per invocation. */
export const LOG_MAX_LINES = 200
/** Max total log bytes kept per invocation (message + level + time, roughly). */
export const LOG_MAX_BYTES = 16 * 1024
/** One log message is cut at this many characters before it counts against the byte cap. */
export const LOG_MAX_MESSAGE_CHARS = 2000
/** Nexow calls per invocation when the token carries no budget. */
export const DEFAULT_CALL_BUDGET = 50

const LOG_LEVELS = new Set(['debug', 'info', 'log', 'warn', 'error'])

/** Secret binding names the platform owns. The manifest validator refuses them too;
 *  this is the belt to that suspender, because `env` is also where the platform
 *  bindings live and `secrets.get('WA_MANIFEST')` must never hand them out. */
function isReservedSecretName(name) {
  return name === 'NEXOW' || name.startsWith('WA_')
}

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/

/**
 * Local egress policy: https only, hostname (not IP literal) in `hosts`.
 * Returns `{ ok: true, url }` or `{ ok: false, reason }` — never throws, so the
 * node host can wrap `globalThis.fetch` with it and the prelude can raise a
 * legible Error from the same answer.
 *
 * @param {unknown} url
 * @param {readonly string[]} hosts
 * @returns {{ ok: true, url: URL } | { ok: false, reason: string }}
 */
export function checkEgress(url, hosts) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return { ok: false, reason: `invalid URL: ${String(url)}` }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `only https is allowed (got ${parsed.protocol.replace(':', '')}: for ${parsed.hostname})` }
  }
  const host = parsed.hostname.toLowerCase()
  // `new URL` already normalises `0x7f000001` / `2130706433` to dotted decimal, so a
  // single dotted-quad test covers the IPv4 disguises; IPv6 hostnames keep brackets.
  if (host.startsWith('[') || IPV4_LITERAL.test(host)) {
    return { ok: false, reason: `IP literals are not allowed (${host}); declare a hostname in permissions.egress` }
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return { ok: false, reason: `${host} is not reachable from a widget backend` }
  }
  const allowed = Array.isArray(hosts) ? hosts.map((h) => String(h).toLowerCase()) : []
  if (!allowed.includes(host)) {
    return { ok: false, reason: `host "${host}" is not declared in the manifest's permissions.egress` }
  }
  return { ok: true, url: parsed }
}

/**
 * Read the budget out of an invocation token WITHOUT verifying it. The prelude
 * never trusts the token for authority — Nitro does — but the budget is a
 * self-limit, and a forged budget only lets the handler hit Nitro's real cap
 * sooner. Malformed input → defaults.
 *
 * @param {string | null | undefined} token
 * @returns {{ calls: number }}
 */
export function readTokenBudget(token) {
  const fallback = { calls: DEFAULT_CALL_BUDGET }
  if (typeof token !== 'string') return fallback
  const head = token.split('.')[0]
  if (!head) return fallback
  try {
    const json = atob(head.replace(/-/g, '+').replace(/_/g, '/'))
    const payload = JSON.parse(json)
    const calls = payload?.b?.calls
    return Number.isFinite(calls) && calls > 0 ? { calls: Math.floor(calls) } : fallback
  } catch {
    return fallback
  }
}

/** Serialise a log argument. Non-strings become JSON so objects stay readable in the
 *  run row; anything JSON can't take (cycles, BigInt) degrades to String(). */
function toMessage(value) {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message
  try {
    const s = JSON.stringify(value)
    return s === undefined ? String(value) : s
  } catch {
    return String(value)
  }
}

/**
 * Build the backend ctx for one invocation.
 *
 * Options:
 *  - manifest     parsed app.json (grants + names; see app/widgets/apps/manifest.ts)
 *  - deploymentId the deployment this Worker is (`ctx.app.id`)
 *  - env          the Worker env: declared secrets + platform bindings
 *  - token        the invocation token, forwarded verbatim on every Nexow call
 *  - call         `{ method, route, query, body, caller }` for api; `{ name, caller }` otherwise
 *  - deadlineAt   ms timestamp the handler must finish by (`ctx.deadline`)
 *  - nexowFetch   `(path, init) => Promise<Response>` → Nitro's `_wa/*` routes
 *  - budget       `{ calls }` — Nexow calls allowed this invocation
 *  - log          optional sink `(entry) => void` mirroring every ACCEPTED line
 *                 (the node host uses it to echo to stderr); the buffer is kept here
 *
 * The returned object carries a NON-ENUMERABLE `__` key with `logs()` and `usage()`
 * accessors for the entry module. Non-enumerable so `Object.keys(ctx)` / spreading
 * inside backend code shows only the documented surface.
 *
 * @param {{
 *   manifest: any, deploymentId?: string, env?: Record<string, unknown>, token?: string,
 *   call?: any, deadlineAt?: number, nexowFetch: (path: string, init: any) => Promise<any>,
 *   budget?: { calls?: number }, log?: (entry: { level: string, message: string, time: number }) => void
 * }} options
 */
export function buildBackendCtx(options) {
  const { manifest = {}, env = {}, token = '', call = {}, nexowFetch } = options
  const deploymentId = options.deploymentId ?? env.WA_DEPLOYMENT_ID ?? ''
  const deadlineAt = Number.isFinite(options.deadlineAt) ? options.deadlineAt : Date.now() + 20_000
  const callBudget = Math.max(1, Math.floor(options.budget?.calls ?? DEFAULT_CALL_BUDGET))
  const sink = typeof options.log === 'function' ? options.log : null
  const permissions = manifest.permissions ?? {}

  // ---- logs -------------------------------------------------------------------
  const lines = []
  let logBytes = 0
  let dropped = 0
  const log = (levelOrMessage, maybeMessage) => {
    const hasLevel = maybeMessage !== undefined && typeof levelOrMessage === 'string' && LOG_LEVELS.has(levelOrMessage)
    const level = hasLevel ? (levelOrMessage === 'log' ? 'info' : levelOrMessage) : 'info'
    let message = toMessage(hasLevel ? maybeMessage : levelOrMessage)
    if (message.length > LOG_MAX_MESSAGE_CHARS) message = message.slice(0, LOG_MAX_MESSAGE_CHARS) + '…'
    // +24 is the per-line overhead of level + time once JSON-encoded.
    const cost = message.length + 24
    if (lines.length >= LOG_MAX_LINES || logBytes + cost > LOG_MAX_BYTES) {
      dropped += 1
      return
    }
    const entry = { level, message, time: Date.now() }
    lines.push(entry)
    logBytes += cost
    if (sink) {
      try { sink(entry) } catch { /* a broken mirror never breaks the handler */ }
    }
  }

  // ---- Nexow calls ------------------------------------------------------------
  const usage = { waCalls: 0, httpCalls: 0 }

  const nexow = async (op, body) => {
    if (usage.waCalls >= callBudget) {
      throw new Error(`call budget exhausted: this invocation may make at most ${callBudget} Nexow calls (${op})`)
    }
    usage.waCalls += 1
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) throw new Error(`deadline passed before ${op}`)
    const init = {
      method: 'POST',
      headers: { 'x-wa-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {})
    }
    // Abort at the deadline so an abandoned handler does not hold a socket past the
    // run; `AbortSignal.timeout` exists in Workers and Node 18+, but a test double
    // for fetch may not care, so it is best-effort.
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(remaining)
    }
    let res
    try {
      res = await nexowFetch(`/_wa/${op}`, init)
    } catch (err) {
      throw new Error(`nexow ${op} unreachable: ${err?.message ?? String(err)}`)
    }
    let envelope
    try {
      envelope = await res.json()
    } catch {
      throw new Error(`nexow ${op} failed: HTTP ${res?.status ?? '?'} with a non-JSON body`)
    }
    if (!envelope || typeof envelope !== 'object') throw new Error(`nexow ${op} failed: malformed envelope`)
    if (envelope.ok !== true) {
      const message = envelope.error?.message ?? `nexow ${op} failed (HTTP ${res?.status ?? '?'})`
      const error = new Error(message)
      if (envelope.error?.code) error.code = envelope.error.code
      throw error
    }
    return envelope.result
  }

  const requireString = (value, what) => {
    if (typeof value !== 'string' || !value) throw new Error(`${what} must be a non-empty string`)
    return value
  }

  // ---- db ---------------------------------------------------------------------
  const db = {
    insert: async (collection, data) => nexow('db', { op: 'insert', collection: requireString(collection, 'collection'), data }),
    get: async (collection, id) => nexow('db', { op: 'get', collection: requireString(collection, 'collection'), id: requireString(id, 'id') }),
    find: async (collection, query) => nexow('db', { op: 'find', collection: requireString(collection, 'collection'), query: query ?? {} }),
    update: async (collection, id, patch) => nexow('db', { op: 'update', collection: requireString(collection, 'collection'), id: requireString(id, 'id'), patch }),
    delete: async (collection, id) => nexow('db', { op: 'delete', collection: requireString(collection, 'collection'), id: requireString(id, 'id') }),
    count: async (collection, where) => nexow('db', { op: 'count', collection: requireString(collection, 'collection'), where: where ?? {} })
  }

  // One blob per (deployment, job) in the reserved `_state` collection; the key
  // defaults to the running handler's name so a job's `state.get()` is its own.
  const defaultStateKey = typeof call?.name === 'string' && call.name ? call.name : 'default'
  const state = {
    get: async (key) => nexow('state', { op: 'get', key: key ?? defaultStateKey }),
    set: async (keyOrValue, maybeValue) =>
      maybeValue === undefined
        ? nexow('state', { op: 'set', key: defaultStateKey, value: keyOrValue })
        : nexow('state', { op: 'set', key: requireString(keyOrValue, 'state key'), value: maybeValue })
  }

  // ---- secrets ----------------------------------------------------------------
  const declaredSecrets = Array.isArray(manifest.secrets) ? manifest.secrets : []
  const secrets = {
    get(name) {
      requireString(name, 'secret name')
      if (isReservedSecretName(name) || !declaredSecrets.includes(name)) {
        throw new Error(`secret "${name}" is not declared in app.json "secrets" — declare it there and set its value in the Backend tab`)
      }
      const value = env[name]
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`secret "${name}" is declared but has no value for this deployment — set it in the Backend tab and redeploy`)
      }
      return value
    }
  }

  // ---- connections ------------------------------------------------------------
  const declaredConnections = Array.isArray(permissions.connections) ? permissions.connections : []
  // Every ctx method is async so a local refusal REJECTS like a server one — a
  // handler's `await ctx.x()` sees one failure mode, never a sync throw it must
  // also try/catch around.
  const connectionCall = async (method, connectionId, params) => {
    requireString(method, 'connection method')
    requireString(connectionId, 'connectionId')
    if (!declaredConnections.includes(connectionId)) {
      throw new Error(`connection "${connectionId}" is not declared in app.json permissions.connections`)
    }
    return nexow('connection', { method, connectionId, params: params ?? {} })
  }
  const connections = {
    call: connectionCall,
    history: (connectionId, params) => connectionCall('history', connectionId, params),
    account: (connectionId, params) => connectionCall('account', connectionId, params),
    wallet: (connectionId, params) => connectionCall('wallet', connectionId, params),
    query: (connectionId, params) => connectionCall('query', connectionId, params),
    // Two spellings: (id, table, rows), and (id, { table, rows, venue? }) for the
    // vault connections that must also name their venue.
    sinkInsert: async (connectionId, tableOrParams, rows) => {
      if (typeof tableOrParams !== 'string') return connectionCall('sinkInsert', connectionId, tableOrParams)
      if (!Array.isArray(rows)) throw new Error('sinkInsert(connectionId, table, rows): rows must be an array')
      return connectionCall('sinkInsert', connectionId, { table: tableOrParams, rows })
    }
  }

  // ---- http -------------------------------------------------------------------
  const egressHosts = Array.isArray(permissions.egress) ? permissions.egress : []
  const http = async (url, init) => {
    // Only the host signs this trigger. Raw fetch has no outbound grants on such
    // invocations; this proxy is the single GET-only network capability.
    let nativeRead = false;
    try { nativeRead = JSON.parse(atob(String(token).split('.')[0].replace(/-/g,'+').replace(/_/g,'/'))).t === 'glance'; } catch {}
    if (nativeRead) {
      const method = String(init?.method || 'GET').toUpperCase();
      if (method !== 'GET') throw new Error('Native glance HTTP is GET-only');
      const result = await nexow('http-read',{url:String(url),method,headers:init?.headers || {}});
      return new Response(result.text,{status:result.status,headers:result.headers || {'content-type':'application/json'}});
    }
    const verdict = checkEgress(url, egressHosts)
    if (!verdict.ok) throw new Error(`http refused: ${verdict.reason}`)
    usage.httpCalls += 1
    // Resolved at call time on purpose: the node host swaps `globalThis.fetch` for
    // an egress-checked one before any handler runs, and the outbound Worker does
    // the equivalent on Cloudflare. Either way this is the platform's fetch.
    return fetch(verdict.url.toString(), init)
  }

  // ---- ai ---------------------------------------------------------------------
  const requireAi = (what) => {
    if (!permissions.ai) throw new Error(`${what} requires app.json permissions.ai`)
  }
  const ai = {
    chat: async (req) => { requireAi('ai.chat'); return nexow('ai/chat', { req: req ?? {} }) },
    agent: async (req) => { requireAi('ai.agent'); return nexow('ai/agent', { req: req ?? {} }) }
  }

  // ---- notify / emit / realtime ----------------------------------------------
  const notify = async (notice) => {
    if (!permissions.notify) throw new Error('notify requires app.json permissions.notify: true')
    return nexow('notify', { notice: typeof notice === 'string' ? { message: notice } : notice ?? {} })
  }
  const emit = async (topic, payload) => nexow('emit', { topic: requireString(topic, 'topic'), payload: payload ?? null })
  // ctx.glance.set / ctx.glance.clear — the deployer's NATIVE HOME SCREEN WIDGET
  // summary, the same contract as the frontend's (app/native/glanceContract.ts).
  // From a job, it keeps that widget fresh while nobody has the app open.
  const glance = {
    set: async (payload) => nexow('glance', { glance: payload ?? null }),
    clear: async () => nexow('glance', { glance: null })
  }
  const declaredChannels = manifest.channels && typeof manifest.channels === 'object' ? manifest.channels : {}
  const realtime = {
    async publish(channel, event, payload) {
      requireString(channel, 'channel')
      requireString(event, 'event')
      if (!Object.prototype.hasOwnProperty.call(declaredChannels, channel)) {
        throw new Error(`channel "${channel}" is not declared in app.json "channels"`)
      }
      return nexow('realtime', { channel, event, payload: payload ?? null })
    }
  }

  // ---- members ----------------------------------------------------------------
  const members = {
    list: async (opts) => nexow('members', { op: 'list', ...(opts ?? {}) }),
    get: async (userId) => nexow('members', { op: 'get', userId: requireString(userId, 'userId') }),
    setRole: async (userId, role) => nexow('members', { op: 'setRole', userId: requireString(userId, 'userId'), role: requireString(role, 'role') }),
    setStatus: async (userId, status) => nexow('members', { op: 'setStatus', userId: requireString(userId, 'userId'), status: requireString(status, 'status') })
  }

  // ---- wallet -----------------------------------------------------------------
  const requireWallet = (what) => {
    if (!permissions.wallet) throw new Error(`${what} requires app.json permissions.wallet`)
  }
  const wallet = {
    createIntent: async (intent) => { requireWallet('wallet.createIntent'); return nexow('wallet/intent', { intent: intent ?? {} }) },
    verify: async (proof) => { requireWallet('wallet.verify'); return nexow('wallet/verify', { proof: proof ?? {} }) }
  }

  // ---- identity ---------------------------------------------------------------
  const auth = call?.caller && typeof call.caller === 'object' ? call.caller : null
  const app = Object.freeze({
    id: deploymentId,
    name: typeof manifest.name === 'string' ? manifest.name : '',
    slug: typeof manifest.slug === 'string' ? manifest.slug : '',
    legacyId: typeof manifest.legacy?.id === 'string' ? manifest.legacy.id : null
  })

  const ctx = {
    db,
    state,
    secrets,
    connections,
    http,
    ai,
    notify,
    emit,
    glance,
    realtime,
    members,
    wallet,
    auth,
    app,
    log,
    deadline: deadlineAt,
    // Declared in the literal (so TypeScript infers it for the entry module and the
    // tests) and then flipped non-enumerable below.
    __: {
      logs() {
        if (dropped === 0) return lines.slice()
        return [...lines, { level: 'warn', message: `log truncated: ${dropped} more line(s) dropped (cap ${LOG_MAX_LINES} lines / ${LOG_MAX_BYTES} bytes)`, time: Date.now() }]
      },
      usage() {
        return { ...usage }
      }
    }
  }
  Object.defineProperty(ctx, '__', { enumerable: false, value: ctx.__ })
  return ctx
}
