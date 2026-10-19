// @vitest-environment node
//
// The Workers for Platforms engine against a fake Cloudflare API and a fake
// DISPATCHER binding. `deploy` is asserted at the wire: the script URL, the
// multipart parts (metadata JSON + every module with its content type and path),
// the bindings and tags; and that a Cloudflare refusal comes back as `{ ok:false,
// error }` with the FIRST error message rather than a throw (that string is what
// the author reads on the deployment row). `invoke` is asserted through what the
// dispatcher is asked for (limits, outbound parameters) and how its failures map
// onto the prelude's envelope. `remove` treats 404 as done.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildMetadata,
  cfErrorMessage,
  resolveWfpNames,
  scriptUrl,
  validateDeployInput,
  wfpEngine,
  type DispatchNamespaceBinding,
  type FetchLike,
  type WfpConfig
} from '~~/server/utils/widgetApps/wfpEngine'
import { preludeDir } from '~~/server/utils/widgetApps/nodeEngine'
import type { DeployInput, EngineDeployment } from '~~/server/utils/widgetApps/engine'

const MANIFEST = {
  version: 1,
  slug: 'hello',
  name: 'Hello',
  api: { hello: { method: 'GET', auth: 'public' } },
  permissions: { egress: ['api.exchange.com', 'Feeds.Example.org'] },
  secrets: ['TOKEN']
}

const deployment = { id: 'dep-wfp-1', scriptName: 'w-dep-wfp-1', manifest: MANIFEST } as unknown as EngineDeployment

const MODULES = [
  { path: 'backend/index.js', code: "import { greet } from './lib/greet.js'\nexport default { api: { hello: async () => greet('x') } }\n" },
  { path: 'backend/lib/greet.js', code: 'export const greet = (n) => `hello ${n}`\n' }
]

const CONFIG: WfpConfig = { accountId: 'acc-123', apiToken: 'tok-abc', namespace: 'nexow-widgets-stg', serviceName: 'nexow-stg' }

interface Call { url: string; init: RequestInit }

/** A fetch double that records every call and answers from a queue (last answer sticks). */
function fakeFetch(answers: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    const next = answers.length > 1 ? answers.shift()! : answers[0]!
    const body = typeof next.body === 'string' ? next.body : JSON.stringify(next.body)
    return new Response(body, { status: next.status, headers: { 'content-type': 'application/json' } })
  }) as FetchLike
  return { fetch, calls }
}

async function partsOf(body: FormData): Promise<Record<string, { type: string; name: string; text: string }>> {
  const out: Record<string, { type: string; name: string; text: string }> = {}
  for (const [key, value] of body.entries()) {
    const file = value as File
    out[key] = { type: file.type, name: file.name, text: await file.text() }
  }
  return out
}

function invocation(path: string) {
  return new Request('https://w.internal' + path, { method: 'POST', headers: { 'x-wa-token': 't.s' }, body: '{}' })
}

describe('wfpEngine.deploy', () => {
  it('PUTs one multipart upload: metadata + prelude + ctx + every backend module at its own path', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { success: true, errors: [], result: { id: 'w-dep-wfp-1' } } }])
    const engine = wfpEngine(null, { ...CONFIG, fetch })
    const result = await engine.deploy({ deployment, modules: MODULES, secrets: { TOKEN: 'shh' }, tags: ['deployer:u1', 'lineage:l1', 'plan:free'] })
    expect(result).toEqual({ ok: true })

    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.url).toBe('https://api.cloudflare.com/client/v4/accounts/acc-123/workers/dispatch/namespaces/nexow-widgets-stg/scripts/w-dep-wfp-1')
    expect(call.init.method).toBe('PUT')
    expect((call.init.headers as Record<string, string>).authorization).toBe('Bearer tok-abc')
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
    expect(call.init.body).toBeInstanceOf(FormData)

    const parts = await partsOf(call.init.body as FormData)
    expect(Object.keys(parts).sort()).toEqual(['backend/index.js', 'backend/lib/greet.js', 'ctx.mjs', 'metadata', 'prelude.mjs', 'processors.mjs'])

    expect(parts.metadata!.type).toBe('application/json')
    const metadata = JSON.parse(parts.metadata!.text)
    expect(metadata).toEqual({
      main_module: 'prelude.mjs',
      compatibility_date: '2025-07-15',
      compatibility_flags: [],
      bindings: [
        { type: 'service', name: 'NEXOW', service: 'nexow-stg' },
        { type: 'plain_text', name: 'WA_DEPLOYMENT_ID', text: 'dep-wfp-1' },
        { type: 'plain_text', name: 'WA_MANIFEST', text: JSON.stringify(MANIFEST) },
        { type: 'secret_text', name: 'TOKEN', text: 'shh' }
      ],
      tags: ['deployer:u1', 'lineage:l1', 'plan:free']
    })
    // No nodejs_compat on purpose: user Workers are Web-APIs-only.
    expect(metadata.compatibility_flags).not.toContain('nodejs_compat')

    // The prelude parts are the REAL sources on disk, under the names the entry imports.
    const dir = preludeDir()
    expect(parts['prelude.mjs']).toEqual({ type: 'application/javascript+module', name: 'prelude.mjs', text: readFileSync(join(dir, 'index.mjs'), 'utf8') })
    expect(parts['ctx.mjs']).toEqual({ type: 'application/javascript+module', name: 'ctx.mjs', text: readFileSync(join(dir, 'ctx.mjs'), 'utf8') })
    expect(parts['processors.mjs']).toEqual({ type: 'application/javascript+module', name: 'processors.mjs', text: readFileSync(join(dir, 'processors.mjs'), 'utf8') })
    expect(parts['prelude.mjs']!.text).toContain("from './ctx.mjs'")
    expect(parts['prelude.mjs']!.text).toContain("import('./backend/index.js')")
    // nodeHost.mjs is node-only and must never be uploaded.
    expect(parts['nodeHost.mjs']).toBeUndefined()

    for (const m of MODULES) {
      expect(parts[m.path]).toEqual({ type: 'application/javascript+module', name: m.path, text: m.code })
    }
  })

  it('uploads a backend import of @nexow/processors rewritten to the shipped processors.mjs', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { success: true, errors: [], result: {} } }])
    const engine = wfpEngine(null, { ...CONFIG, fetch })
    const modules = [
      { path: 'backend/index.js', code: "import { PROCESSORS } from '@nexow/processors'\nimport { rule } from './lib/rule.js'\nexport default { jobs: { tick: async () => [Object.keys(PROCESSORS).length, rule()] } }\n" },
      { path: 'backend/lib/rule.js', code: "import { rsiValue } from \"@nexow/processors\"\nexport const rule = () => typeof rsiValue\n" }
    ]
    expect(await engine.deploy({ deployment, modules, secrets: {} })).toEqual({ ok: true })
    const parts = await partsOf(calls[0]!.init.body as FormData)
    expect(parts['backend/index.js']!.text).toContain("from '../processors.mjs'")
    expect(parts['backend/lib/rule.js']!.text).toContain('from "../../processors.mjs"')
    expect(Object.values(parts).some((p) => p.text.includes('@nexow/processors') && p.name.startsWith('backend/'))).toBe(false)
    expect(parts['processors.mjs']!.text).toContain('export {')
  })

  it('maps a Cloudflare refusal to { ok:false, error } with the first legible message — never throws', async () => {
    const { fetch } = fakeFetch([{
      status: 400,
      body: { success: false, errors: [{ code: 10021, message: 'Uncaught Error: No such module "node:fs". imported from "backend/index.js"' }, { code: 10000, message: 'second' }], result: null }
    }])
    const engine = wfpEngine(null, { ...CONFIG, fetch })
    const result = await engine.deploy({ deployment, modules: MODULES, secrets: {}, tags: [] })
    expect(result).toEqual({ ok: false, error: 'Uncaught Error: No such module "node:fs". imported from "backend/index.js" (Cloudflare error 10021)' })
  })

  it('a success:false envelope on HTTP 200, a non-JSON body and a network failure all come back as ok:false', async () => {
    const soft = fakeFetch([{ status: 200, body: { success: false, errors: [{ code: 10001, message: 'nope' }] } }])
    expect(await wfpEngine(null, { ...CONFIG, fetch: soft.fetch }).deploy({ deployment, modules: MODULES, secrets: {}, tags: [] }))
      .toEqual({ ok: false, error: 'nope (Cloudflare error 10001)' })

    const html = fakeFetch([{ status: 502, body: '<html>bad gateway</html>' }])
    const r2 = await wfpEngine(null, { ...CONFIG, fetch: html.fetch }).deploy({ deployment, modules: MODULES, secrets: {}, tags: [] })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toMatch(/HTTP 502/)

    const down: FetchLike = async () => { throw new TypeError('fetch failed') }
    expect(await wfpEngine(null, { ...CONFIG, fetch: down }).deploy({ deployment, modules: MODULES, secrets: {}, tags: [] }))
      .toEqual({ ok: false, error: 'fetch failed' })
  })

  it('refuses locally what the contract forbids, before any round-trip', async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: { success: true } }])
    const engine = wfpEngine(null, { ...CONFIG, fetch })
    const bad: Array<{ modules: { path: string; code: string }[]; secrets: Record<string, string> }> = [
      { modules: [{ path: 'backend/../index.js', code: '' }], secrets: {} },
      { modules: [{ path: 'prelude.mjs', code: 'export default {}' }], secrets: {} },
      { modules: [{ path: 'backend/lib/x.js', code: '' }], secrets: {} },
      { modules: MODULES, secrets: { WA_MANIFEST: 'x' } },
      { modules: MODULES, secrets: { NEXOW: 'x' } },
      { modules: MODULES, secrets: { lower: 'x' } }
    ]
    for (const input of bad) {
      const r = await engine.deploy({ deployment, ...input, tags: [] })
      expect(r.ok, JSON.stringify(input)).toBe(false)
    }
    expect(calls).toHaveLength(0)
    expect(validateDeployInput({ deployment, modules: MODULES, secrets: { TOKEN: 'v' } })).toBeNull()

    const unconfigured = wfpEngine(null, { ...CONFIG, apiToken: '', fetch })
    const r = await unconfigured.deploy({ deployment, modules: MODULES, secrets: {}, tags: [] })
    expect(r).toEqual({ ok: false, error: 'Workers for Platforms is not configured (set NUXT_CF_ACCOUNT_ID and NUXT_CF_API_TOKEN)' })
  })
})

describe('wfpEngine.invoke', () => {
  function fakeDispatcher(behaviour: (name: string) => Promise<Response>) {
    const seen: Array<{ name: string; args: unknown; options: unknown }> = []
    const binding: DispatchNamespaceBinding = {
      get(name, args, options) {
        seen.push({ name, args, options })
        return { fetch: () => behaviour(name) }
      }
    }
    return { binding, seen }
  }

  it('asks the dispatcher for the script with the plan limits and the outbound parameters', async () => {
    const ok = new Response(JSON.stringify({ ok: true, result: 1, logs: [], usage: { waCalls: 0, wallMs: 1 } }), { status: 200 })
    const { binding, seen } = fakeDispatcher(async () => ok)
    const engine = wfpEngine({ DISPATCHER: binding }, CONFIG)
    const res = await engine.invoke({ deployment, request: invocation('/api/hello'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: ['api.exchange.com', 'feeds.example.org'] })
    expect(res).toBe(ok)
    expect(seen).toEqual([{
      name: 'w-dep-wfp-1',
      args: {},
      options: {
        limits: { cpuMs: 50, subRequests: 20 },
        outbound: { allowedHosts: 'api.exchange.com,feeds.example.org', deploymentId: 'dep-wfp-1' }
      }
    }])
  })

  it('maps "Worker not found", CPU-limit and other throws onto the envelope; never rejects', async () => {
    const notFound = wfpEngine({ DISPATCHER: fakeDispatcher(async () => { throw new Error('Worker not found') }).binding }, CONFIG)
    const a = await notFound.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })
    expect(a.status).toBe(200)
    expect(await a.json()).toEqual({ ok: false, error: { message: 'backend is not deployed', code: 'notDeployed' }, logs: [], usage: { waCalls: 0, wallMs: 0 } })

    const cpu = wfpEngine({ DISPATCHER: fakeDispatcher(async () => { throw new Error('Worker exceeded CPU time limit.') }).binding }, CONFIG)
    expect(await (await cpu.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json())
      .toMatchObject({ ok: false, error: { message: 'cpu limit exceeded', code: 'cpuLimit' } })

    const sub = wfpEngine({ DISPATCHER: fakeDispatcher(async () => { throw new Error('Too many subrequests.') }).binding }, CONFIG)
    expect(await (await sub.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json())
      .toMatchObject({ ok: false, error: { code: 'subRequests' } })

    const other = wfpEngine({ DISPATCHER: fakeDispatcher(async () => { throw new Error('internal error') }).binding }, CONFIG)
    expect(await (await other.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json())
      .toEqual({ ok: false, error: { message: 'internal error' }, logs: [], usage: { waCalls: 0, wallMs: 0 } })

    // A non-200 from the platform (the prelude itself always answers 200) is folded in too.
    const platform = wfpEngine({ DISPATCHER: fakeDispatcher(async () => new Response('Worker exceeded resource limits: CPU', { status: 503 })).binding }, CONFIG)
    expect(await (await platform.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json())
      .toMatchObject({ ok: false, error: { code: 'cpuLimit' } })

    const missing = wfpEngine({}, CONFIG)
    expect(await (await missing.invoke({ deployment, request: invocation('/job/poll'), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json())
      .toMatchObject({ ok: false, error: { code: 'notConfigured' } })
  })
})

describe('wfpEngine.remove', () => {
  it('DELETEs the script; 404 and an already-gone envelope are success; other failures throw', async () => {
    const gone = fakeFetch([{ status: 200, body: { success: true, errors: [], result: null } }])
    await wfpEngine(null, { ...CONFIG, fetch: gone.fetch }).remove(deployment)
    expect(gone.calls[0]!.init.method).toBe('DELETE')
    expect(gone.calls[0]!.url).toBe(scriptUrl(CONFIG, 'w-dep-wfp-1'))

    const missing = fakeFetch([{ status: 404, body: { success: false, errors: [{ code: 10007, message: 'workers.api.error.script_not_found' }] } }])
    await expect(wfpEngine(null, { ...CONFIG, fetch: missing.fetch }).remove(deployment)).resolves.toBeUndefined()

    const denied = fakeFetch([{ status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] } }])
    await expect(wfpEngine(null, { ...CONFIG, fetch: denied.fetch }).remove(deployment)).rejects.toThrow('Authentication error (Cloudflare error 10000)')
  })
})

describe('wfp helpers', () => {
  it('namespace and service name resolve from each other', () => {
    expect(resolveWfpNames({})).toEqual({ namespace: 'nexow-widgets', serviceName: 'nexow' })
    expect(resolveWfpNames({ namespace: 'nexow-widgets-stg' })).toEqual({ namespace: 'nexow-widgets-stg', serviceName: 'nexow-stg' })
    expect(resolveWfpNames({ serviceName: 'nexow-dev' })).toEqual({ namespace: 'nexow-widgets-dev', serviceName: 'nexow-dev' })
    expect(resolveWfpNames({ namespace: 'custom-ns', serviceName: 'custom' })).toEqual({ namespace: 'custom-ns', serviceName: 'custom' })
    expect(resolveWfpNames({ namespace: 'custom-ns' })).toEqual({ namespace: 'custom-ns', serviceName: 'nexow' })
  })

  it('metadata and error formatting', () => {
    const meta = buildMetadata({ deployment, serviceName: 'nexow', secrets: {}, tags: undefined })
    expect(meta.bindings.map((b) => b.name)).toEqual(['NEXOW', 'WA_DEPLOYMENT_ID', 'WA_MANIFEST'])
    expect(meta.tags).toEqual([])
    expect(cfErrorMessage(500, null, '   oops\n\n')).toBe('Cloudflare API answered HTTP 500: oops')
    expect(cfErrorMessage(400, { errors: [{ message: 'm' }] })).toBe('m')
    expect(scriptUrl({ accountId: 'a/b', namespace: 'n s' }, 'w-1')).toBe('https://api.cloudflare.com/client/v4/accounts/a%2Fb/workers/dispatch/namespaces/n%20s/scripts/w-1')
  })
})
