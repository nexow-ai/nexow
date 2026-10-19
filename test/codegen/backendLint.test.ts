// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { lintWidgetBackend, literalHttpHosts, mentionsHandler } from '~/codegen/backendLint'

const f = (path: string, code = '') => ({ path, code })
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, slug: 'app', name: 'App', ...extra })

const good = [
  f('index.js', 'export function render(ctx) {}'),
  f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } }, jobs: { poll: { schedule: '5m' } }, permissions: { egress: ['api.x.com'] } })),
  f('backend/index.js', "import { fmt } from './lib/fmt.js'\nexport default { api: { async quotes(req, ctx) { return fmt(await ctx.http('https://api.x.com/q')) } }, jobs: { poll: async (ctx) => { await ctx.db.insert('rows', {}) } } }"),
  f('backend/lib/fmt.js', 'export const fmt = (x) => x')
]

describe('lintWidgetBackend', () => {
  it('is silent for an ordinary widget and for a well-formed app', () => {
    expect(lintWidgetBackend([f('index.js', 'export function render() {}')])).toEqual([])
    expect(lintWidgetBackend(good)).toEqual([])
  })

  it('flags half an app', () => {
    expect(lintWidgetBackend([f('index.js'), f('app.json', manifest())])[0]).toMatch(/no backend\/index\.js/)
    expect(lintWidgetBackend([f('index.js'), f('backend/index.js', 'export default {}')])[0]).toMatch(/no app\.json/)
  })

  it('reports an invalid manifest with its issues', () => {
    const out = lintWidgetBackend([f('index.js'), f('app.json', manifest({ version: 2 })), f('backend/index.js', 'export default {}')])
    expect(out.join('\n')).toMatch(/app\.json is invalid[\s\S]*version/)
  })

  it('flags imports the server cannot provide', () => {
    const tree = [
      good[0]!, good[1]!,
      f('backend/index.js', "import x from 'https://esm.sh/x'\nimport fs from 'node:fs'\nimport y from 'lodash'\nimport z from '../index.js'\nimport w from './missing.js'\nimport { PROCESSORS } from '@nexow/processors'\nexport default { api: { quotes() {} }, jobs: { poll() {} } }")
    ]
    const out = lintWidgetBackend(tree)
    expect(out.some((i) => i.includes("'https://esm.sh/x'") && i.includes('no CDN'))).toBe(true)
    expect(out.some((i) => i.includes("'node:fs'"))).toBe(true)
    expect(out.some((i) => i.includes("'lodash'"))).toBe(true)
    expect(out.some((i) => i.includes("'../index.js'") && i.includes('leaves backend/'))).toBe(true)
    expect(out.some((i) => i.includes('no backend/missing.js'))).toBe(true)
    expect(out.some((i) => i.includes("'@nexow/processors'"))).toBe(false)
  })

  it('flags browser globals, raw network calls and undeclared egress', () => {
    const tree = [
      good[0]!,
      f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } } })),
      f('backend/index.js', "export default { api: { async quotes(req, ctx) { document.title = 'x'; await fetch('https://a.com'); const ws = new WebSocket('wss://b'); return ctx.http('https://api.y.com/z') } } }")
    ]
    const out = lintWidgetBackend(tree).join('\n')
    expect(out).toMatch(/`document`/)
    expect(out).toMatch(/calls fetch\(\) directly/)
    expect(out).toMatch(/WebSocket/)
    expect(out).toMatch(/api\.y\.com, which app\.json does not declare/)
    // ctx.http and ctx.fetch-shaped member calls are not "raw fetch".
    expect(lintWidgetBackend([good[0]!, good[1]!, f('backend/index.js', 'export default { api: { async quotes(req, ctx) { return ctx.http("https://api.x.com") } }, jobs: { poll() {} } }')])).toEqual([])
  })

  it('flags declared handlers that nothing defines, and a missing default export', () => {
    const tree = [
      good[0]!,
      f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } }, jobs: { poll: { schedule: '5m' } }, events: ['member.joined'] })),
      f('backend/index.js', 'const handlers = { api: { quotes: async () => 1 } }')
    ]
    const out = lintWidgetBackend(tree)
    expect(out.some((i) => i.includes('no default export'))).toBe(true)
    expect(out.some((i) => i.includes("job 'poll'"))).toBe(true)
    expect(out.some((i) => i.includes("event 'member.joined'"))).toBe(true)
    expect(out.some((i) => i.includes("route 'quotes'"))).toBe(false)
  })

  it('runs the injected syntax check per file', () => {
    const out = lintWidgetBackend(good, { syntaxError: (code) => (code.includes('fmt =') ? 'Unexpected token' : null) })
    expect(out).toEqual(['backend/lib/fmt.js is not valid JavaScript and fails to parse: Unexpected token.'])
  })
})

describe('helpers', () => {
  it('literalHttpHosts reads only literal first arguments', () => {
    expect(literalHttpHosts("ctx.http('https://A.com/x'); ctx.http(`https://b.com`); ctx.http(url); ctx.http('nope')")).toEqual(['a.com', 'b.com'])
  })
  it('mentionsHandler recognises method, arrow and quoted keys', () => {
    expect(mentionsHandler('{ quotes(req) {} }', 'quotes')).toBe(true)
    expect(mentionsHandler('{ quotes: async () => 1 }', 'quotes')).toBe(true)
    expect(mentionsHandler("{ 'member.joined': (e) => e }", 'member.joined')).toBe(true)
    expect(mentionsHandler('const quotesCount = 1', 'quotes')).toBe(false)
  })
})

describe('buildVerifierLint includes the backend lint', () => {
  it('reports a backend issue through the shared verifier and nothing for a frontend-only tree', async () => {
    const { buildVerifierLint } = await import('~/codegen/widgetPrompt')
    const lint = buildVerifierLint()
    const entry = 'export async function render(ctx) { ctx.mount.textContent = "x" }'
    const plain = lint(entry, [{ path: 'index.js', code: entry }, { path: 'README.md', code: '# w' }])
    expect(plain.some((i) => i.includes('backend/'))).toBe(false)
    const app = lint(entry, [
      { path: 'index.js', code: entry },
      { path: 'README.md', code: '# w' },
      { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'app', name: 'App', jobs: { poll: { schedule: '5m' } } }) },
      { path: 'backend/index.js', code: 'export default { jobs: { async poll(ctx) { await fetch("https://x.com") } } }' }
    ])
    expect(app.some((i) => i.includes('calls fetch() directly'))).toBe(true)
  })
})
