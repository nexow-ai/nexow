// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { WidgetAppEngine } from '../../../server/utils/widgetApps/engine'

vi.mock('../../../server/utils/widgetApps/invocationToken', async (orig) => ({
  ...(await orig<object>()),
  signingKeyMaterial: () => signingKey
}))
let signingKey = 'test-key'

const { preflightBackend, preflightScriptName, PREFLIGHT_TAG } = await import('../../../server/utils/widgetApps/preflight')

const files = (manifest: object = { version: 1, slug: 'desk', name: 'Desk', api: { quotes: { method: 'GET', auth: 'public' } } }) => [
  { path: 'index.js', code: 'export async function render() {}' },
  { path: 'app.json', code: JSON.stringify(manifest) },
  { path: 'backend/index.js', code: 'export default { api: { quotes: async () => ({}) } }' }
]

function engine(describe: unknown, over: Partial<WidgetAppEngine> = {}) {
  const calls: string[] = []
  const e: WidgetAppEngine = {
    deploy: vi.fn(async (input) => {
      calls.push(`deploy:${input.deployment.scriptName}:${(input.tags ?? []).join(',')}`)
      return { ok: true as const }
    }),
    invoke: vi.fn(async () => new Response(JSON.stringify(describe), { status: 200 })),
    remove: vi.fn(async (d) => { calls.push(`remove:${d.scriptName}`) }),
    ...over
  }
  return { e, calls }
}

beforeEach(() => { signingKey = 'test-key' })

describe('preflightBackend', () => {
  it('is clean when every declared handler exists, and removes its throwaway script', async () => {
    const { e, calls } = engine({ ok: true, result: { api: ['quotes'], jobs: [], events: [], tools: [] }, logs: [], usage: {} })
    expect(await preflightBackend({ files: files(), runId: 'job-1', engine: e })).toEqual([])
    expect(calls).toEqual([`deploy:pf-job-1:${PREFLIGHT_TAG}`, 'remove:pf-job-1'])
  })

  it('never names the real script: the live backend is not touched', () => {
    expect(preflightScriptName('abc')).toMatch(/^pf-/)
    expect(preflightScriptName('../../w-123')).not.toContain('/')
  })

  it('reports a declared handler the code does not export', async () => {
    const { e } = engine({ ok: true, result: { api: [], jobs: [], events: [], tools: [] }, logs: [], usage: {} })
    const issues = await preflightBackend({ files: files(), runId: 'j', engine: e })
    expect(issues.join(' ')).toContain('quotes')
  })

  it('reports a backend that fails to load, and still cleans up', async () => {
    const { e, calls } = engine({ ok: false, error: { message: 'SyntaxError: boom' }, logs: [], usage: {} })
    expect((await preflightBackend({ files: files(), runId: 'j', engine: e })).join(' ')).toContain('boom')
    expect(calls.at(-1)).toBe('remove:pf-j')
  })

  it('reports an upload the platform refused', async () => {
    const { e } = engine({}, { deploy: vi.fn(async () => ({ ok: false as const, error: 'node:fs is not allowed' })) })
    expect((await preflightBackend({ files: files(), runId: 'j', engine: e })).join(' ')).toContain('node:fs')
  })

  it('reports an invalid manifest without uploading anything', async () => {
    const { e } = engine({})
    const issues = await preflightBackend({ files: files({ version: 1, slug: 'NOT VALID', name: 'x' }), runId: 'j', engine: e })
    expect(issues.length).toBeGreaterThan(0)
    expect(e.deploy).not.toHaveBeenCalled()
  })

  it.each<[string, () => void, (e: WidgetAppEngine) => void]>([
    ['the platform losing a script it was just given', () => {}, (e) => { e.invoke = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { message: 'gone', code: 'notDeployed' }, logs: [], usage: {} }))) }],
    ['the engine throwing', () => {}, (e) => { e.deploy = vi.fn(async () => { throw new Error('down') }) }],
    ['no signing key to invoke it with', () => { signingKey = '' }, () => {}]
  ])('says nothing about %s: a check that could not run never blocks a build', async (_label, arrange, tweak) => {
    arrange()
    const { e } = engine({ ok: true, result: {}, logs: [], usage: {} })
    tweak(e)
    expect(await preflightBackend({ files: files(), runId: 'j', engine: e })).toEqual([])
  })

  it('leaves a widget with no backend alone', async () => {
    const { e } = engine({})
    expect(await preflightBackend({ files: [{ path: 'index.js', code: 'x' }], runId: 'j', engine: e })).toEqual([])
    expect(e.deploy).not.toHaveBeenCalled()
  })

  it('never lets a failed clean-up reach the build', async () => {
    const { e } = engine({ ok: true, result: { api: ['quotes'] }, logs: [], usage: {} }, { remove: vi.fn(async () => { throw new Error('nope') }) })
    await expect(preflightBackend({ files: files(), runId: 'j', engine: e })).resolves.toEqual([])
  })
})
