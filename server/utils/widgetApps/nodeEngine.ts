// The node engine: widget app backends on worker_threads, for `nuxt dev` and vitest.
//
// It runs the SAME prelude Cloudflare runs (server/widgetApps/prelude/*.mjs) so a
// backend that works here works there — the only extra file is nodeHost.mjs, the
// thread entry that stands in for the platform's bindings, outbound egress Worker
// and isolate kill (see its header). Layout per deployment, under the OS temp dir:
//
//   nexow-widget-apps/<deploymentId>/
//     package.json      {"type":"module"} — `.js` must load as ESM here exactly as the
//                       upload treats it; without this Node would sniff each file
//     index.mjs ctx.mjs nodeHost.mjs      the prelude
//     processors.mjs                      `@nexow/processors`; backend imports of it are
//                                         rewritten to this file (platformImports.ts)
//     backend/index.js backend/…          the author's modules, relative imports intact
//     bindings.json     WA_MANIFEST, WA_DEPLOYMENT_ID and the secret values (0600)
//
// Why the prelude is read from disk and not bundled with `?raw`: Vite's `?raw` is
// not a Nitro loader (server/utils/changelogSource.ts learned this the hard way —
// `nuxt dev` tried to open the literal path), and Nitro's dev bundle rewrites
// `import.meta.url` to `.nuxt/dev/index.mjs`, so one relative path cannot serve
// both the source layout (vitest) and the bundle. `preludeDir()` probes the few
// layouts that exist. Cloudflare never reaches this file; the wfp engine ships the
// prelude sources through `nitro.virtual` (the changelog precedent) — Phase 1.
//
// Secrets are written to the temp dir in clear. This engine never runs in
// production: it is the dev stand-in, and `.dev.vars` lives in the same trust zone.

import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { DeployInput, DeployResult, EngineDeployment, InvokeInput, WidgetAppEngine } from './engine'
import { linkPlatformImports, PLATFORM_PROCESSORS_MODULE } from './platformImports'

const PRELUDE_FILES = ['index.mjs', 'ctx.mjs', 'nodeHost.mjs', PLATFORM_PROCESSORS_MODULE] as const
const ROOT_DIRNAME = 'nexow-widget-apps'
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
/** Module paths the engine accepts: under `backend/`, portable characters, no `..`. */
const SAFE_MODULE_PATH = /^backend\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|mjs|json)$/
/** Grace after the prelude's own deadline before the thread is killed: the prelude
 *  answers `timeout` itself for async handlers; the kill is for CPU-bound loops that
 *  never yield to its timer. */
const KILL_GRACE_MS = 1000
const DEFAULT_DEADLINE_MS = 20_000

const JSON_HEADERS = { 'content-type': 'application/json' }

export interface NodeEngineOptions {
  /** Origin the thread's `env.NEXOW.fetch` is rewritten to (`_wa/*` lives there). */
  nexowOrigin?: string
  /** Where deployments are materialised; defaults to `<tmpdir>/nexow-widget-apps`. */
  rootDir?: string
  /** Mirror accepted backend log lines to this sink (the dev server prints them). */
  onLog?: (deploymentId: string, line: { level: string; message: string; time: number }) => void
}

let resolvedPreludeDir: string | null = null

/** Locate the prelude sources for whichever layout is running this code. */
export function preludeDir(): string {
  if (resolvedPreludeDir) return resolvedPreludeDir
  const here = import.meta.url
  const candidates = [
    // source layout: server/utils/widgetApps/nodeEngine.ts → server/widgetApps/prelude
    fileURLToPath(new URL('../../widgetApps/prelude/', here)),
    // Nitro bundles: .nuxt/dev/index.mjs or .output/server/index.mjs → <root>/server/…
    fileURLToPath(new URL('../../server/widgetApps/prelude/', here)),
    join(process.cwd(), 'server', 'widgetApps', 'prelude')
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.mjs')) && existsSync(join(dir, 'nodeHost.mjs'))) {
      resolvedPreludeDir = dir
      return dir
    }
  }
  throw new Error(`widget apps prelude not found (looked in ${candidates.join(', ')})`)
}

function envelope(message: string): Response {
  return new Response(
    JSON.stringify({ ok: false, error: { message }, logs: [], usage: { waCalls: 0, wallMs: 0 } }),
    { status: 200, headers: JSON_HEADERS }
  )
}

function defaultOrigin(): string {
  return process.env.NEXOW_WIDGET_APPS_ORIGIN || `http://localhost:${process.env.PORT || 3000}`
}

export function nodeEngine(options: NodeEngineOptions = {}): WidgetAppEngine {
  const rootDir = options.rootDir ?? join(tmpdir(), ROOT_DIRNAME)
  const nexowOrigin = options.nexowOrigin ?? defaultOrigin()

  const dirOf = (deployment: EngineDeployment): string => {
    if (!SAFE_ID.test(deployment.id)) throw new Error(`unsafe deployment id "${deployment.id}"`)
    return join(rootDir, deployment.id)
  }

  const deploy = async (input: DeployInput): Promise<DeployResult> => {
    let dir: string
    try {
      dir = dirOf(input.deployment)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
    try {
      const src = preludeDir()
      const prelude = await Promise.all(PRELUDE_FILES.map(async (name) => [name, await readFile(join(src, name), 'utf8')] as const))
      // Validate every module BEFORE touching the disk so a bad list leaves the
      // previous deployment intact — the wfp upload is all-or-nothing too.
      for (const m of input.modules) {
        if (!SAFE_MODULE_PATH.test(m.path)) return { ok: false, error: `module path "${m.path}" is not allowed (backend/*.js|mjs|json)` }
        if (!resolve(dir, m.path).startsWith(dir + sep)) return { ok: false, error: `module path "${m.path}" escapes the deployment` }
        if (typeof m.code !== 'string') return { ok: false, error: `module "${m.path}" has no code` }
      }
      if (!input.modules.some((m) => m.path === 'backend/index.js')) return { ok: false, error: 'backend/index.js is missing' }
      for (const name of Object.keys(input.secrets ?? {})) {
        if (name === 'NEXOW' || name.startsWith('WA_')) return { ok: false, error: `secret name "${name}" is reserved` }
      }

      await rm(dir, { recursive: true, force: true })
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'package.json'), '{"type":"module"}\n')
      for (const [name, code] of prelude) await writeFile(join(dir, name), code)
      for (const m of linkPlatformImports(input.modules)) {
        const target = resolve(dir, m.path)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, m.code)
      }
      const bindings = {
        ...input.secrets,
        WA_DEPLOYMENT_ID: input.deployment.id,
        WA_MANIFEST: JSON.stringify(input.deployment.manifest ?? {})
      }
      await writeFile(join(dir, 'bindings.json'), JSON.stringify(bindings), { mode: 0o600 })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }

  const invoke = async (input: InvokeInput): Promise<Response> => {
    let dir: string
    try {
      dir = dirOf(input.deployment)
    } catch (err) {
      return envelope((err as Error).message)
    }
    if (!existsSync(join(dir, 'nodeHost.mjs')) || !existsSync(join(dir, 'bindings.json'))) {
      return envelope(`deployment ${input.deployment.id} is not materialised (deploy first)`)
    }
    let env: Record<string, string>
    try {
      env = JSON.parse(await readFile(join(dir, 'bindings.json'), 'utf8'))
    } catch (err) {
      return envelope(`deployment ${input.deployment.id} bindings unreadable: ${(err as Error).message}`)
    }

    const req = input.request
    const method = req.method || 'POST'
    const wire = {
      url: req.url,
      method,
      headers: [...req.headers.entries()],
      body: method === 'GET' || method === 'HEAD' ? undefined : await req.text()
    }
    const deadlineHeader = Number(req.headers.get('x-wa-deadline'))
    const deadlineAt = Number.isFinite(deadlineHeader) && deadlineHeader > 0 ? deadlineHeader : Date.now() + DEFAULT_DEADLINE_MS

    const startedAt = Date.now()
    const result = await new Promise<Record<string, unknown>>((resolveEnvelope) => {
      let settled = false
      const settle = (value: Record<string, unknown>) => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        // Always terminate: an abandoned handler may still be running behind the
        // envelope, and a dev server must not accumulate threads per cron tick.
        void worker.terminate()
        resolveEnvelope(value)
      }
      const worker = new Worker(join(dir, 'nodeHost.mjs'), {
        workerData: { env, nexowOrigin, request: wire, egressHosts: input.egressHosts ?? [] },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
        stderr: false,
        stdout: false
      })
      const killTimer = setTimeout(() => {
        settle({ ok: false, error: { message: 'timeout' }, logs: [], usage: { waCalls: 0, wallMs: Date.now() - startedAt } })
      }, Math.max(0, deadlineAt - Date.now()) + KILL_GRACE_MS)
      worker.on('message', (value: Record<string, unknown>) => settle(value))
      worker.on('error', (err: Error) => {
        settle({ ok: false, error: { message: err.message, stack: err.stack }, logs: [], usage: { waCalls: 0, wallMs: Date.now() - startedAt } })
      })
      worker.on('exit', (code: number) => {
        settle({ ok: false, error: { message: `backend thread exited (code ${code}) without answering` }, logs: [], usage: { waCalls: 0, wallMs: Date.now() - startedAt } })
      })
    })

    if (options.onLog && Array.isArray(result.logs)) {
      for (const line of result.logs as Array<{ level: string; message: string; time: number }>) {
        options.onLog(input.deployment.id, line)
      }
    }
    return new Response(JSON.stringify(result), { status: 200, headers: JSON_HEADERS })
  }

  const remove = async (deployment: EngineDeployment): Promise<void> => {
    await rm(dirOf(deployment), { recursive: true, force: true })
  }

  return { deploy, invoke, remove }
}
