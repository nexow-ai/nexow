// @vitest-environment node
//
// The node engine end to end: a hello-world backend (two modules, relative import)
// is materialised under a temp root and invoked on worker_threads, with a local
// `node:http` server standing in for Nitro's `_wa/*` routes. It records what the
// thread sends (path, token header, body) so the test proves the full chain —
// engine → nodeHost shim → prelude → ctx → NEXOW.fetch rewrite → Nexow — not just
// that a thread started. Also: the deadline kill for a CPU-bound loop (which the
// prelude's own timer can never interrupt), the egress wrap on the GLOBAL fetch,
// and that `remove` leaves nothing behind.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { nodeEngine, preludeDir } from '~~/server/utils/widgetApps/nodeEngine'
import { chooseEngine, widgetAppEngine, type EngineDeployment } from '~~/server/utils/widgetApps/engine'
import { fromBot } from '~/widgets/apps/convert/fromBot'
import { backendFiles } from '~/widgets/apps/tree'
import { BOT_ID, docFor } from '../widgets/apps/convert/harness'

interface Seen { path: string; token: string | undefined; body: any }

const MANIFEST = {
  version: 1,
  slug: 'hello',
  name: 'Hello',
  api: { hello: { method: 'GET', auth: 'public' } },
  jobs: { poll: { schedule: '5m', timeoutMs: 30000 } },
  collections: { prices: { read: 'backend', schema: { p: 'number' } } },
  permissions: { egress: ['api.exchange.com'] },
  secrets: ['TOKEN']
}

const deployment = { id: 'dep-node-1', scriptName: 'w-dep-node-1', manifest: MANIFEST } as unknown as EngineDeployment

const MODULES = [
  {
    path: 'backend/index.js',
    code: `import { greet } from './lib/greet.js'
export default {
  api: {
    hello: async (req, ctx) => ({ status: 200, body: { text: greet(req.query.name), secret: ctx.secrets.get('TOKEN'), app: ctx.app.slug } })
  },
  jobs: {
    poll: async (ctx) => {
      ctx.log('tick')
      const row = await ctx.db.insert('prices', { p: 42 })
      return { id: row.id }
    },
    spin: () => { for (;;) {} },
    leak: async () => { const r = await fetch('https://evil.example/x'); return r.status },
    allowed: async (ctx) => { const r = await ctx.http('https://api.exchange.com/ping'); return r.status },
    nodeOnly: async () => (await import('node:fs')).existsSync('/')
  }
}
`
  },
  { path: 'backend/lib/greet.js', code: 'export const greet = (n) => `hello ${n ?? "world"}`\n' }
]

let server: Server
let origin: string
let root: string
const seen: Seen[] = []

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'nexow-wa-test-'))
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seen.push({ path: req.url ?? '', token: req.headers['x-wa-token'] as string | undefined, body: raw ? JSON.parse(raw) : null })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: true, result: { id: 'row-9' } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  rmSync(root, { recursive: true, force: true })
})

function invocation(path: string, body: unknown, deadlineMs = 10_000) {
  return new Request('https://w.internal' + path, {
    method: 'POST',
    headers: { 'x-wa-token': 'tok.sig', 'x-wa-deadline': String(Date.now() + deadlineMs), 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
}

describe('nodeEngine', () => {
  it('finds the prelude sources on disk', () => {
    const dir = preludeDir()
    for (const f of ['index.mjs', 'ctx.mjs', 'nodeHost.mjs', 'processors.mjs']) expect(existsSync(join(dir, f))).toBe(true)
  })

  it('deploy materialises prelude + modules + bindings; invoke runs api and job through Nexow', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    const result = await engine.deploy({ deployment, modules: MODULES, secrets: { TOKEN: 'shh' }, tags: [] })
    expect(result).toEqual({ ok: true })
    const dir = join(root, deployment.id)
    for (const f of ['index.mjs', 'ctx.mjs', 'nodeHost.mjs', 'package.json', 'bindings.json', 'backend/index.js', 'backend/lib/greet.js']) {
      expect(existsSync(join(dir, f)), f).toBe(true)
    }

    const describe_ = await (await engine.invoke({ deployment, request: invocation('/describe', {}), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json()
    expect(describe_).toMatchObject({ ok: true, result: { api: ['hello'], jobs: ['poll', 'spin', 'leak', 'allowed', 'nodeOnly'], events: [], tools: [] } })

    const api = await (await engine.invoke({
      deployment,
      request: invocation('/api/hello', { call: { method: 'GET', route: 'hello', query: { name: 'nexow' }, caller: null } }),
      limits: { cpuMs: 50, subRequests: 20 },
      egressHosts: []
    })).json()
    expect(api).toMatchObject({ ok: true, status: 200, result: { text: 'hello nexow', secret: 'shh', app: 'hello' } })
    expect(seen).toHaveLength(0)

    const job = await (await engine.invoke({
      deployment,
      request: invocation('/job/poll', { call: { name: 'poll' } }),
      limits: { cpuMs: 50, subRequests: 20 },
      egressHosts: []
    })).json()
    expect(job).toMatchObject({ ok: true, result: { id: 'row-9' }, logs: [{ level: 'info', message: 'tick' }], usage: { waCalls: 1 } })
    expect(seen).toEqual([{ path: '/_wa/db', token: 'tok.sig', body: { op: 'insert', collection: 'prices', data: { p: 42 } } }])
  })

  it('deadline: a CPU-bound handler is killed and answered with error "timeout"', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    const started = Date.now()
    const res = await engine.invoke({ deployment, request: invocation('/job/spin', {}, 300), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })
    const body = await res.json()
    expect(body).toMatchObject({ ok: false, error: { message: 'timeout' } })
    expect(Date.now() - started).toBeLessThan(5000)
  }, 15_000)

  it('egress: the global fetch is held to the allow-list; ctx.http on a declared host goes out', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    const leak = await (await engine.invoke({ deployment, request: invocation('/job/leak', {}), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: ['api.exchange.com'] })).json()
    expect(leak.ok).toBe(false)
    expect(leak.error.message).toContain('egress refused')
    expect(leak.error.message).toContain('evil.example')
  })

  it('refuses unsafe inputs before touching the disk', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    const bad = { ...deployment, id: '../escape' }
    expect(await engine.deploy({ deployment: bad, modules: MODULES, secrets: {} })).toMatchObject({ ok: false, error: expect.stringContaining('unsafe deployment id') })
    expect(await engine.deploy({ deployment: { ...deployment, id: 'dep-x' }, modules: [{ path: '../index.mjs', code: '' }], secrets: {} })).toMatchObject({ ok: false, error: expect.stringContaining('not allowed') })
    expect(await engine.deploy({ deployment: { ...deployment, id: 'dep-x' }, modules: [{ path: 'backend/lib.js', code: '' }], secrets: {} })).toMatchObject({ ok: false, error: 'backend/index.js is missing' })
    expect(await engine.deploy({ deployment: { ...deployment, id: 'dep-x' }, modules: MODULES, secrets: { WA_MANIFEST: 'x' } })).toMatchObject({ ok: false, error: expect.stringContaining('reserved') })
    expect(existsSync(join(root, 'dep-x'))).toBe(false)
    const notDeployed = await (await engine.invoke({ deployment: { ...deployment, id: 'dep-x' }, request: invocation('/describe', {}), limits: { cpuMs: 1, subRequests: 1 }, egressHosts: [] })).json()
    expect(notDeployed.error.message).toContain('not materialised')
  })

  it('a converted bot — which imports @nexow/processors — deploys and loads (the module ships beside the prelude)', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    const out = fromBot({ botId: BOT_ID, doc: docFor('threshold'), enabled: true })
    const bot = { id: 'dep-node-bot', scriptName: 'w-dep-node-bot', manifest: out.manifest } as unknown as EngineDeployment
    const modules = backendFiles(out.files).map((f) => ({ path: f.path, code: f.code }))
    expect(modules.find((m) => m.path === 'backend/index.js')!.code).toContain("from '@nexow/processors'")
    expect(await engine.deploy({ deployment: bot, modules, secrets: {} })).toEqual({ ok: true })
    expect(existsSync(join(root, bot.id, 'processors.mjs'))).toBe(true)
    const described = await (await engine.invoke({ deployment: bot, request: invocation('/describe', {}), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })).json()
    expect(described).toMatchObject({ ok: true, result: { jobs: ['tick'] } })
    await engine.remove(bot)
  })

  it('remove deletes the deployment directory', async () => {
    const engine = nodeEngine({ rootDir: root, nexowOrigin: origin })
    await engine.remove(deployment)
    expect(existsSync(join(root, deployment.id))).toBe(false)
    await expect(engine.remove(deployment)).resolves.toBeUndefined()
  })
})

describe('widgetAppEngine selection', () => {
  const saved = process.env.NEXOW_WIDGET_APPS_ENGINE
  afterAll(() => {
    if (saved === undefined) delete process.env.NEXOW_WIDGET_APPS_ENGINE
    else process.env.NEXOW_WIDGET_APPS_ENGINE = saved
  })

  it('node without a DISPATCHER, wfp with one, off throws', async () => {
    delete process.env.NEXOW_WIDGET_APPS_ENGINE
    expect(chooseEngine(undefined)).toBe('node')
    expect(chooseEngine({ DISPATCHER: {} })).toBe('wfp')
    expect(typeof widgetAppEngine(undefined).invoke).toBe('function')
    // wfp resolves to a real engine now; unconfigured, it fails closed with a
    // legible error rather than throwing at construction.
    const wfp = widgetAppEngine({ DISPATCHER: {} })
    expect(typeof wfp.deploy).toBe('function')
    process.env.NEXOW_WIDGET_APPS_ENGINE = 'node'
    expect(chooseEngine({ DISPATCHER: {} })).toBe('node')
    process.env.NEXOW_WIDGET_APPS_ENGINE = 'off'
    expect(() => widgetAppEngine(undefined)).toThrow('widget apps engine is off')
    process.env.NEXOW_WIDGET_APPS_ENGINE = 'wfp'
    const forced = widgetAppEngine(undefined)
    const unconfigured = await forced.deploy({ deployment, modules: MODULES, secrets: {}, tags: [] })
    expect(unconfigured.ok).toBe(false)
    if (!unconfigured.ok) expect(unconfigured.error).toMatch(/NUXT_CF_ACCOUNT_ID/)
    // No DISPATCHER in this process: invoke answers the envelope, never rejects.
    const res = await forced.invoke({ deployment, request: invocation('/describe', {}), limits: { cpuMs: 50, subRequests: 20 }, egressHosts: [] })
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'notConfigured' } })
  })

  it('on Cloudflare without a DISPATCHER it is off, never the node engine', () => {
    delete process.env.NEXOW_WIDGET_APPS_ENGINE
    const ua = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Cloudflare-Workers' }, configurable: true })
    try {
      expect(chooseEngine(undefined)).toBe('off')
      expect(chooseEngine({ DISPATCHER: {} })).toBe('wfp')
      expect(() => widgetAppEngine(undefined)).toThrow(/not configured on this deployment/)
    } finally {
      if (ua) Object.defineProperty(globalThis, 'navigator', ua)
      else delete (globalThis as { navigator?: unknown }).navigator
    }
  })
})
