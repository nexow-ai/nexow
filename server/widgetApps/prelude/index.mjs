// The user Worker's main module: one `fetch(request, env)` that turns an internal
// invocation into a call on the author's `backend/index.js` and answers with a JSON
// envelope. Pure ESM, Web APIs only (see ctx.mjs for why).
//
// Who calls this: Nitro, through `env.DISPATCHER.get('w-<id>').fetch(...)` on
// Cloudflare, or through a worker_thread shim (nodeHost.mjs) in `nuxt dev` / vitest.
// Both hand over the same thing — `https://w.internal/<kind>/<name>` with the
// invocation token and deadline in headers and `{ call, input }` in the body — so
// this file never knows which engine is running it.
//
// The HTTP status is ALWAYS 200. Handler failures travel inside the envelope
// (`ok:false`) because the dispatcher reports its own failures (limits exceeded,
// script missing) as non-200 responses, and the caller must be able to tell "the
// author's code threw" from "the platform could not run it" without parsing bodies.
//
// `createHandler({ loadBackend })` exists so tests can hand in a backend object
// instead of a module next to this file; the default export loads `./backend/index.js`
// lazily — the module graph is uploaded beside the prelude on Cloudflare, and the
// node engine materialises the same layout in a temp dir.

import { buildBackendCtx, readTokenBudget } from './ctx.mjs'

export const KINDS = Object.freeze(['api', 'job', 'event', 'tool', 'describe'])
/** Mirrors AGENT_JOB_PREFIX in app/widgets/apps/manifest.ts (this module imports nothing). */
const AGENT_JOB_PREFIX = 'agent:'

/** Which export of `backend/index.js` holds each kind's handlers. */
const EXPORT_OF = Object.freeze({ api: 'api', job: 'jobs', event: 'events', tool: 'tools' })

/** Default handler budget when the request carries no usable `x-wa-deadline`
 *  (= STEP_BUDGET_MS parity with the widget API executor). */
export const DEFAULT_DEADLINE_MS = 20_000

const ERROR_MESSAGE_CHARS = 2000
const ERROR_STACK_CHARS = 4000

const JSON_HEADERS = { 'content-type': 'application/json' }

function json(envelope) {
  return new Response(JSON.stringify(envelope), { status: 200, headers: JSON_HEADERS })
}

function describeError(err) {
  const message = String(err?.message ?? err ?? 'unknown error').slice(0, ERROR_MESSAGE_CHARS)
  const out = { message }
  if (typeof err?.stack === 'string' && err.stack) out.stack = err.stack.slice(0, ERROR_STACK_CHARS)
  if (typeof err?.code === 'string') out.code = err.code
  return out
}

function keysOf(value) {
  return value && typeof value === 'object' ? Object.keys(value).filter((k) => typeof value[k] === 'function') : []
}

/** `{ status, body }` from an api handler is an explicit HTTP answer; anything else
 *  is the body of a 200. Only the exact two-key shape is interpreted so a handler
 *  returning a record that happens to have a `status` field is not misread. */
function apiResult(value) {
  if (
    value && typeof value === 'object' && !Array.isArray(value) &&
    Number.isInteger(value.status) && value.status >= 100 && value.status <= 599 &&
    Object.keys(value).every((k) => k === 'status' || k === 'body' || k === 'headers')
  ) {
    return { status: value.status, result: value.body ?? null }
  }
  return { status: 200, result: value === undefined ? null : value }
}

function parseManifest(env) {
  if (typeof env?.WA_MANIFEST !== 'string' || !env.WA_MANIFEST) return {}
  try {
    const parsed = JSON.parse(env.WA_MANIFEST)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Build the Worker `fetch` handler.
 *
 * @param {{ loadBackend?: () => Promise<any>, nexowFetch?: (env: any) => (path: string, init: any) => Promise<Response> }} [options]
 */
export function createHandler(options = {}) {
  let backendPromise = null
  const loadBackend = options.loadBackend ?? (() => import('./backend/index.js').then((m) => m.default ?? m))
  const getBackend = () => {
    // Cached per isolate: the module graph does not change under a deployment, and a
    // warm isolate serving the next cron tick should not re-evaluate the author's code.
    if (!backendPromise) {
      backendPromise = Promise.resolve().then(loadBackend).catch((err) => {
        backendPromise = null
        throw err
      })
    }
    return backendPromise
  }
  // On Workers for Platforms the call leaves through the global fetch: the outbound Worker
  // recognises `https://nexow.internal/_wa/*` and hands it to the platform Worker over ITS
  // service binding. A binding on the user Worker itself would run the platform's handler
  // inside this Worker's outbound context, where the platform's own requests (Supabase, AI
  // providers) are refused as undeclared egress. The node host has no outbound Worker and
  // supplies `env.NEXOW` instead.
  const makeNexowFetch = options.nexowFetch ?? ((env) => (path, init) => {
    const request = new Request('https://nexow.internal' + path, init)
    if (env?.NEXOW && typeof env.NEXOW.fetch === 'function') return env.NEXOW.fetch(request)
    return fetch(request)
  })

  return async function fetch(request, env) {
    const startedAt = Date.now()
    const finish = (partial, ctx) => json({
      ...partial,
      logs: ctx ? ctx.__.logs() : [],
      usage: { ...(ctx ? ctx.__.usage() : { waCalls: 0 }), wallMs: Date.now() - startedAt }
    })

    let kind = ''
    let name = ''
    try {
      const url = new URL(request.url)
      const parts = url.pathname.split('/').filter(Boolean)
      kind = parts[0] ?? ''
      name = parts.slice(1).join('/')
    } catch {
      return finish({ ok: false, error: { message: 'invalid invocation URL' } })
    }
    if (!KINDS.includes(kind)) {
      return finish({ ok: false, error: { message: `unknown invocation kind "${kind}" (expected ${KINDS.join('|')})` } })
    }

    let backend
    try {
      backend = await getBackend()
    } catch (err) {
      return finish({ ok: false, error: describeError(err) })
    }
    if (!backend || typeof backend !== 'object') {
      return finish({ ok: false, error: { message: 'backend/index.js has no default export object' } })
    }

    if (kind === 'describe') {
      return finish({
        ok: true,
        result: {
          api: keysOf(backend.api),
          jobs: keysOf(backend.jobs),
          events: keysOf(backend.events),
          tools: keysOf(backend.tools)
        }
      })
    }

    if (!name) return finish({ ok: false, error: { message: `missing ${kind} name in invocation URL` } })
    // A declared agent's scheduled run (`agent:<key>`, app.json `agents`) needs no handler of
    // the author's: it is one host agent run, made back through ctx.ai.agent so it executes in
    // the host's request context like any other agent call.
    // The host builds the URL with encodeURIComponent, so the `:` arrives as %3A.
    let jobName = name
    try { jobName = decodeURIComponent(name) } catch { /* not encoded: use as is */ }
    const agentKey = kind === 'job' && jobName.startsWith(AGENT_JOB_PREFIX) ? jobName.slice(AGENT_JOB_PREFIX.length) : null
    const handler = agentKey !== null
      ? (ctx) => ctx.ai.agent({ agent: agentKey })
      : backend[EXPORT_OF[kind]]?.[name]
    if (typeof handler !== 'function') {
      return finish({ ok: false, error: { message: `no ${kind} handler named ${name}` } })
    }

    let body = {}
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
      if (!body || typeof body !== 'object') throw new Error('not an object')
    } catch {
      return finish({ ok: false, error: { message: 'invalid invocation body (expected JSON { call, input })' } })
    }

    const token = request.headers.get('x-wa-token') ?? ''
    const deadlineHeader = Number(request.headers.get('x-wa-deadline'))
    const deadlineAt = Number.isFinite(deadlineHeader) && deadlineHeader > 0 ? deadlineHeader : startedAt + DEFAULT_DEADLINE_MS
    const call = body.call && typeof body.call === 'object' ? { ...body.call } : {}
    if (!call.name) call.name = name

    const ctx = buildBackendCtx({
      manifest: parseManifest(env),
      deploymentId: typeof env?.WA_DEPLOYMENT_ID === 'string' ? env.WA_DEPLOYMENT_ID : '',
      env: env ?? {},
      token,
      call,
      deadlineAt,
      nexowFetch: makeNexowFetch(env),
      budget: readTokenBudget(token)
    })

    const run = async () => {
      switch (kind) {
        case 'api': {
          const req = {
            method: typeof call.method === 'string' ? call.method : 'GET',
            route: typeof call.route === 'string' ? call.route : name,
            query: call.query && typeof call.query === 'object' ? call.query : {},
            body: call.body === undefined ? null : call.body,
            caller: ctx.auth
          }
          return handler(req, ctx)
        }
        case 'job':
          return handler(ctx)
        case 'event':
          return handler(body.input === undefined ? null : body.input, ctx)
        case 'tool':
          return handler(body.input === undefined ? null : body.input, ctx)
        default:
          throw new Error(`unreachable kind ${kind}`)
      }
    }

    // Abandon, don't cancel (the withDeadline.ts rationale): a handler that never
    // settles is still cut off here, and the engine kills the isolate/thread after
    // the envelope is out, so the abandoned work costs nothing beyond this run.
    let timer
    const deadline = new Promise((_, reject) => {
      const remaining = Math.max(0, deadlineAt - Date.now())
      timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { __timeout: true })), remaining)
    })

    try {
      const value = await Promise.race([run(), deadline])
      const shaped = kind === 'api' ? apiResult(value) : { result: value === undefined ? null : value }
      try {
        return finish({ ok: true, ...shaped }, ctx)
      } catch (err) {
        return finish({ ok: false, error: { message: `result is not JSON-serializable: ${err?.message ?? err}` } }, ctx)
      }
    } catch (err) {
      if (err?.__timeout) {
        ctx.log('error', `${kind}/${name} exceeded its deadline (${Math.max(0, deadlineAt - startedAt)} ms)`)
        return finish({ ok: false, error: { message: 'timeout' } }, ctx)
      }
      return finish({ ok: false, error: describeError(err) }, ctx)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}

export default { fetch: createHandler() }
