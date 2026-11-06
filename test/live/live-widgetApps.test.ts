// @vitest-environment node
//
// LIVE Workers for Platforms verification: a hello-world widget app backend is
// uploaded through the real wfp engine into the STAGING dispatch namespace, its
// presence is asserted through the Cloudflare API, and it is removed again. This
// proves the upload shape Cloudflare actually accepts (multipart parts, the
// service binding to nexow-stg, no nodejs_compat) — the unit tests can only
// assert what we SEND. End-to-end invocation needs the DISPATCHER binding, which
// only exists inside the deployed Worker; that is a documented stg curl, not a test.
//
// Gated: NEXOW_LIVE=1 plus a Cloudflare account id + API token scoped to the
// dispatch namespace (hermetic CI collects + skips). Override the namespace with
// NUXT_WIDGET_APPS_NAMESPACE (defaults to nexow-widgets-stg ↔ nexow-stg); the
// namespace must already exist (`wrangler dispatch-namespace create …`).

import { describe, it, expect, afterAll } from 'vitest'
import { resolveWfpNames, scriptUrl, wfpEngine, type WfpConfig } from '~~/server/utils/widgetApps/wfpEngine'
import type { EngineDeployment } from '~~/server/utils/widgetApps/engine'

const ACCOUNT_ID = process.env.NUXT_CF_ACCOUNT_ID ?? ''
const API_TOKEN = process.env.NUXT_CF_API_TOKEN ?? ''
const ENABLED = process.env.NEXOW_LIVE === '1' && !!API_TOKEN && !!ACCOUNT_ID

const names = resolveWfpNames({
  namespace: process.env.NUXT_WIDGET_APPS_NAMESPACE || 'nexow-widgets',
  serviceName: process.env.NUXT_WIDGET_APPS_SERVICE_NAME || ''
})
const CONFIG: WfpConfig = { accountId: ACCOUNT_ID, apiToken: API_TOKEN, ...names }

/** A unique script per run so a parallel/aborted run never collides. */
const RUN_ID = `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const deployment = {
  id: RUN_ID,
  scriptName: `w-${RUN_ID}`,
  manifest: { version: 1, slug: 'live-hello', name: 'Live hello', api: { hello: { method: 'GET', auth: 'public' } }, permissions: { egress: [] }, secrets: ['TOKEN'] }
} as unknown as EngineDeployment

const MODULES = [
  { path: 'backend/index.js', code: "import { greet } from './lib/greet.js'\nexport default { api: { hello: async (req) => ({ status: 200, body: { text: greet(req.query.name) } }) } }\n" },
  { path: 'backend/lib/greet.js', code: 'export const greet = (n) => `hello ${n ?? "world"}`\n' }
]

async function cfGet(url: string): Promise<{ status: number; body: any }> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${API_TOKEN}` }, signal: AbortSignal.timeout(30_000) })
  let body: any = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body }
}

describe.runIf(ENABLED)('live: widget apps on Workers for Platforms (the shared namespace)', () => {
  const engine = wfpEngine(null, CONFIG)

  afterAll(async () => {
    // Belt and suspenders: never leave a live script behind, even on a failed assertion.
    try { await engine.remove(deployment) } catch { /* already gone or never uploaded */ }
  })

  it(`deploys a hello-world into ${names.namespace} bound to ${names.serviceName}, lists it, then removes it`, async () => {
    const result = await engine.deploy({ deployment, modules: MODULES, secrets: { TOKEN: 'live-secret' }, tags: ['deployer:live', 'lineage:live', 'plan:free'] })
    expect(result, JSON.stringify(result)).toEqual({ ok: true })

    const listed = await cfGet(scriptUrl(CONFIG, deployment.scriptName))
    expect(listed.status).toBe(200)
    expect(listed.body?.success).toBe(true)
    expect(listed.body?.result?.script?.id ?? listed.body?.result?.id).toBe(deployment.scriptName)

    const settings = await cfGet(scriptUrl(CONFIG, deployment.scriptName) + '/settings')
    if (settings.status === 200 && Array.isArray(settings.body?.result?.bindings)) {
      const bindings = settings.body.result.bindings as Array<{ type: string; name: string; service?: string }>
      expect(bindings.find((b) => b.name === 'NEXOW')).toMatchObject({ type: 'service', service: names.serviceName })
      expect(bindings.map((b) => b.name)).toEqual(expect.arrayContaining(['WA_DEPLOYMENT_ID', 'WA_MANIFEST', 'TOKEN']))
      expect(settings.body.result.compatibility_flags ?? []).not.toContain('nodejs_compat')
    }

    await engine.remove(deployment)
    const gone = await cfGet(scriptUrl(CONFIG, deployment.scriptName))
    expect(gone.status).toBe(404)

    // Removing twice is idempotent (the sweep and undeploy may both reach a row).
    await expect(engine.remove(deployment)).resolves.toBeUndefined()
  }, 120_000)

  it('a backend that imports node:* is refused by Cloudflare with a legible error on the row', async () => {
    const nodeOnly = { ...deployment, id: `${RUN_ID}-node`, scriptName: `w-${RUN_ID}-node` } as EngineDeployment
    const result = await engine.deploy({
      deployment: nodeOnly,
      modules: [{ path: 'backend/index.js', code: "import { existsSync } from 'node:fs'\nexport default { api: { hello: async () => existsSync('/') } }\n" }],
      secrets: {},
      tags: []
    })
    try {
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/node:fs|No such module|nodejs_compat/i)
    } finally {
      try { await engine.remove(nodeOnly) } catch { /* never uploaded */ }
    }
  }, 120_000)
})
