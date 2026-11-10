// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { lintWidgetBackend, lintWidgetBackendWarnings, literalHttpHosts, maskJsSource, mentionsHandler } from '~/codegen/backendLint'
import { buildVerifierLint } from '~/codegen/widgetPrompt'

const f = (path: string, code = '') => ({ path, code })
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, slug: 'app', name: 'App', ...extra })

const good = [
  f('index.js', 'export function render(ctx) {}'),
  f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } }, jobs: { poll: { schedule: '5m' } }, collections: { rows: { read: 'backend' } }, permissions: { egress: ['api.x.com'] } })),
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

  it('mentionsHandler recognises the shorthand over a handler defined elsewhere', () => {
    const code = 'const quotes = async (req, ctx) => 1\nconst orders = async () => 2\nexport default { api: { quotes, orders } }'
    expect(mentionsHandler(code, 'quotes')).toBe(true)
    expect(mentionsHandler(code, 'orders')).toBe(true)
    expect(mentionsHandler('export default { api: { quotesV2 } }', 'quotes')).toBe(false)
    expect(lintWidgetBackend([
      { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'q', name: 'Q', api: { quotes: { method: 'GET', auth: 'public' } } }) },
      { path: 'index.js', code: 'export function render(){}' },
      { path: 'backend/index.js', code: "import { quotes } from './routes.js'\nexport default { api: { quotes } }" },
      { path: 'backend/routes.js', code: 'export async function quotes(req, ctx) { return { ok: true } }' }
    ]).filter((i) => i.includes('defines a handler'))).toEqual([])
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

describe('maskJsSource', () => {
  it('keeps length and code, blanks comments and string text', () => {
    const code = "// ctx.db.insert('x')\nconst a = 'ctx.db.insert(1)' /* ctx.backend */; ctx.db.query('y')"
    const masked = maskJsSource(code)
    expect(masked).toHaveLength(code.length)
    expect(masked).not.toContain('insert')
    expect(masked).not.toContain('backend')
    expect(masked).toContain('ctx.db.query(')
    expect(masked.split('\n')).toHaveLength(2)
  })

  it('keeps the code inside a template interpolation, including nested templates and braces', () => {
    const masked = maskJsSource('const s = `ctx.db.insert ${ {a: `ctx.db.update ${ctx.db.query}`}.a } ctx.db.delete`; ctx.app')
    expect(masked).toContain('ctx.db.query')
    expect(masked).not.toContain('insert')
    expect(masked).not.toContain('update')
    expect(masked).not.toContain('delete')
    expect(masked).toContain('ctx.app')
  })
})

describe('lintWidgetBackend: across the two halves', () => {
  const app = (frontend: string, backendCode = 'export default { api: { quotes: async (req, ctx) => ({}) } }', extra: Record<string, unknown> = {}) => [
    f('index.js', frontend),
    f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } }, collections: { orders: { read: 'members' }, 'user-scores': { read: 'public' } }, ...extra })),
    f('backend/index.js', backendCode)
  ]

  it('is silent when the frontend and backend agree', () => {
    expect(lintWidgetBackend(app(
      "export async function render(ctx) { await ctx.backend.call('quotes', {}); await ctx.db.query('user-scores', {}) }",
      "export default { api: { quotes: async (req, ctx) => { await ctx.db.insert('orders', {}); return ctx.db.find('user-scores', {}) } } }"
    ))).toEqual([])
  })

  it('flags collections the manifest does not declare, on both sides', () => {
    const out = lintWidgetBackend(app(
      "export async function render(ctx) { await ctx.db.query('nope') }",
      "export default { api: { quotes: async (req, ctx) => ctx.db.insert('missing', {}) } }"
    ))
    expect(out.some((i) => i.startsWith('index.js') && i.includes("'nope'") && i.includes('orders, user-scores'))).toBe(true)
    expect(out.some((i) => i.startsWith('backend/index.js') && i.includes("'missing'"))).toBe(true)
  })

  it('flags frontend writes, and a backend reaching for the frontend ctx.db.query', () => {
    const out = lintWidgetBackend(app(
      "export async function render(ctx) { await ctx.db.insert('orders', {}); await ctx.db.update('orders', 'a', {}); await ctx.db.delete('orders', 'a') }",
      "export default { api: { quotes: async (req, ctx) => ctx.db.query('orders') } }"
    ))
    for (const m of ['insert', 'update', 'delete']) expect(out.some((i) => i.includes(`calls ctx.db.${m}()`) && i.includes('backend-only'))).toBe(true)
    expect(out.some((i) => i.startsWith('backend/index.js') && i.includes('ctx.db.query()') && i.includes('find'))).toBe(true)
  })

  it('flags a route the manifest does not declare', () => {
    const out = lintWidgetBackend(app("export async function render(ctx) { await ctx.backend.call('qoutes') }"))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/ctx\.backend\.call\('qoutes'\)/)
    expect(out[0]).toMatch(/declared: quotes/)
  })

  it('flags ctx.db / ctx.backend with no backend at all, and only then', () => {
    const out = lintWidgetBackend([f('index.js', "export function render(ctx) { ctx.backend.call('x') }"), f('lib.js', 'export const a = 1')])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/^index\.js uses ctx\.db or ctx\.backend/)
    expect(lintWidgetBackend([f('index.js', "// ctx.db.query('x') would need a backend\nexport function render(ctx) { ctx.el.textContent = 'ctx.backend.call' }")])).toEqual([])
    expect(lintWidgetBackend([f('index.js', 'export function render() { const ctx = canvas.getContext("2d"); ctx.fillRect(0, 0, 1, 1) }')])).toEqual([])
  })

  it.each([
    ['arrow', 'quotes: async (ctx, input) => ctx.db.find("orders")'],
    ['one-param arrow', 'quotes: async (ctx) => ctx.db.find("orders")'],
    ['bare arrow', 'quotes: ctx => ctx.db.find("orders")'],
    ['method', 'async quotes(ctx, input) { return ctx.db.find("orders") }'],
    ['function', 'quotes: async function (ctx, input) { return ctx.db.find("orders") }']
  ])('flags a (ctx, input) api handler: %s', (_label, handler) => {
    const out = lintWidgetBackend(app('export function render() {}', `export default { api: { ${handler} } }`))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatch(/api handler 'quotes' takes ctx as its FIRST argument/)
    expect(out[0]).toMatch(/\(req, ctx\)/)
  })

  it.each([
    ['correct order', 'quotes: async (req, ctx) => load(req, read(ctx))'],
    ['a helper that takes ctx, called inside', 'quotes: async (req, ctx) => { const q = async (ctx, n) => n; return q(ctx, h(ctx)) }'],
    ['a handler from elsewhere', 'quotes: handlers.quotes']
  ])('stays quiet on %s', (_label, handler) => {
    expect(lintWidgetBackend(app('export function render() {}', `const handlers = {}; export default { api: { ${handler} } }`))).toEqual([])
  })

  it('checks events and tools with their own shapes, and leaves jobs alone', () => {
    const out = lintWidgetBackend([
      f('index.js', 'export function render() {}'),
      f('app.json', manifest({ events: ['member.joined'], tools: { lookup: { description: 'x', input: {} } }, jobs: { poll: { schedule: '5m' } }, permissions: { ai: { maxRounds: 1 } } })),
      f('backend/index.js', "export default { events: { 'member.joined': async (ctx, evt) => {} }, tools: { lookup: (ctx) => 1 }, jobs: { poll: async (ctx) => {} } }")
    ])
    expect(out.some((i) => i.includes("events handler 'member.joined'") && i.includes('(evt, ctx)'))).toBe(true)
    expect(out.some((i) => i.includes("tools handler 'lookup'") && i.includes('(input, ctx)'))).toBe(true)
    expect(out.some((i) => i.includes('jobs handler'))).toBe(false)
  })

  it('ignores mentions in comments and strings, and computed names', () => {
    expect(lintWidgetBackend(app(
      "// ctx.db.insert('orders', x) and ctx.backend.call('old')\nexport async function render(ctx) { const help = \"ctx.db.delete('nope')\"; const r = 'quotes'; await ctx.backend.call(r); await ctx.db.query(`user-${r}`) }"
    ))).toEqual([])
  })
})

describe('frontend reads of a read:backend collection', () => {
  const tree = [
    f('index.js', "export async function render(ctx) { await ctx.db.query('audit') }"),
    f('app.json', manifest({ collections: { audit: { read: 'backend' } } })),
    f('backend/index.js', 'export default {}')
  ]

  it('is a warning, never an issue', () => {
    expect(lintWidgetBackend(tree)).toEqual([])
    expect(lintWidgetBackendWarnings(tree)).toEqual([expect.stringContaining("read: 'backend'")])
  })

  it('buys no repair round by itself, and rides along when one is already being spent', () => {
    const verifier = buildVerifierLint()
    const readme = f('README.md', `# Audit\n\n${'Reads the audit collection so the deployer can see what ran. '.repeat(10)}`)
    expect(verifier(tree[0]!.code, [...tree, readme])).toEqual([])
    const broken = [...tree.slice(0, 2), readme, f('backend/index.js', "export default { api: { x: (ctx) => 1 } }")]
    const noisy = verifier(tree[0]!.code, broken)
    expect(noisy.some((i) => i.includes('FIRST argument'))).toBe(true)
    expect(noisy.some((i) => i.includes("read: 'backend'"))).toBe(true)
  })

  it('stays quiet for a members or public read, or an undeclared one (that is an issue instead)', () => {
    const t = (read: string) => [tree[0]!, f('app.json', manifest({ collections: { audit: { read } } })), tree[2]!]
    expect(lintWidgetBackendWarnings(t('members'))).toEqual([])
    expect(lintWidgetBackendWarnings(t('public'))).toEqual([])
    expect(lintWidgetBackendWarnings([tree[0]!, f('app.json', manifest()), tree[2]!])).toEqual([])
  })
})

describe('the verifier on a correct backend', () => {
  const tree = [
    f('index.js', "export async function render(ctx) { await ctx.backend.call('quotes', {}) }"),
    f('app.json', manifest({ api: { quotes: { method: 'GET', auth: 'public' } } })),
    f('backend/index.js', 'export default { api: { quotes: async (req, ctx) => ({ status: 200, body: {} }) } }'),
    f('README.md', `# Quotes\n\n${'Serves quotes from a backend route so every viewer reads the same. '.repeat(10)}`)
  ]

  it('does not call `export default` invalid JavaScript, which would buy a repair round for every backend', () => {
    expect(buildVerifierLint()(tree[0]!.code, tree)).toEqual([])
  })

  it('still reports a real syntax error in the entry, and only once', () => {
    const broken = tree.map((x) => (x.path === 'backend/index.js' ? f(x.path, 'export default { api: { quotes: async (req, ctx) => ( } }') : x))
    const issues = buildVerifierLint()(tree[0]!.code, broken).filter((i) => i.includes('not valid JavaScript'))
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatch(/^backend\/index\.js/)
  })
})
