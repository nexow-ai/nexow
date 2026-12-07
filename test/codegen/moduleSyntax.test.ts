// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { installAcornParser, parseModule } from '~/codegen/moduleParser'
import { installModuleParser, lintModuleBindings, moduleSyntaxError, writeFeedback } from '~/codegen/moduleSyntax'
import { buildVerifierLint, lintWidgetCode } from '~/codegen/widgetPrompt'

const f = (path: string, code: string) => ({ path, code })
const BROKEN = 'export async function render(ctx) {\n  const a = [1, 2\n  ctx.root.textContent = a\n}\n'

beforeAll(() => installAcornParser())
afterAll(() => installModuleParser(null))

describe('a host that forbids code generation (every Worker)', () => {
  it('used to pass a module that does not parse; with the parser it is reported with its line', () => {
    const NativeFunction = globalThis.Function
    vi.stubGlobal('Function', function Function() { throw new EvalError('Code generation from strings disallowed for this context') })
    try {
      installModuleParser(null)
      expect(moduleSyntaxError(BROKEN)).toBeNull() // the old blind spot
      installAcornParser()
      expect(moduleSyntaxError(BROKEN)).toMatch(/line 3/)
      expect(buildVerifierLint()(BROKEN, [f('index.js', BROKEN)]).join('\n')).toContain('not valid JavaScript')
    } finally {
      vi.stubGlobal('Function', NativeFunction)
      vi.unstubAllGlobals()
    }
  })
})

describe('moduleSyntaxError', () => {
  it.each([
    ['multi-line import', "import {\n a,\n b\n} from './x.js'\nexport const render = () => a + b"],
    ['re-exports', "export * from './x.js'\nexport { a as b } from './y.js'"],
    ['default export', 'export default { fetch() {} }'],
    ['top-level await and dynamic import', "const m = await import('https://esm.sh/x')\nexport const render = () => m"],
    ['modern syntax', 'class A { #x = 1; static { A.y = 2 } get x() { return this.#x ?? 0 } }\nexport const render = (c) => c?.root?.[`a${new A().x}`]']
  ])('accepts %s', (_name, code) => { expect(moduleSyntaxError(code)).toBeNull() })

  it.each([
    ['a duplicate declaration', 'const a = 1\nconst a = 2', /already been declared/],
    ['an export of nothing', 'export { nope }', /nope/],
    ['an unclosed block', 'export function render() {', /line 1/]
  ])('rejects %s', (_name, code, why) => { expect(moduleSyntaxError(code)).toMatch(why) })
})

describe('lintModuleBindings', () => {
  it('names an import the target does not export, and what it does export', () => {
    const issues = lintModuleBindings([f('index.js', "import { fmtPrice } from './lib/format.js'\nexport const render = () => fmtPrice(1)"), f('lib/format.js', 'export const formatPrice = (n) => n')])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('`fmtPrice`')
    expect(issues[0]).toContain('formatPrice')
  })

  it('names a function used without importing it', () => {
    const issues = lintModuleBindings([f('index.js', "import './ui/table.js'\nexport function render(ctx) {\n  drawTable(ctx.root)\n}"), f('ui/table.js', 'export function drawTable(el) { el.hidden = false }')])
    expect(issues).toEqual([expect.stringMatching(/index\.js uses `drawTable` at line 3 without importing it \(ui\/table\.js exports it\)/)])
  })

  it('stays silent on valid trees: renames, defaults, namespaces, export *, locals and keys of the same name', () => {
    expect(lintModuleBindings([
      f('index.js', "import def, { a as x, z } from './lib/all.js'\nimport * as ns from './lib/b.js'\nexport function render(ctx) { const { total } = ctx; return [def, x, z, ns.whatever, total, { subtotal: 1 }.subtotal, typeof subtotal] }"),
      f('lib/all.js', "export * from './b.js'\nexport { b as a } from './b.js'\nexport default 1"),
      f('lib/b.js', 'export const b = 1, [z, { total }] = [2, { total: 3 }]\nexport function subtotal() {}')
    ])).toEqual([])
  })

  it('does not guess about a module it cannot see through', () => {
    expect(lintModuleBindings([f('index.js', "import { q } from './lib/cdn.js'\nexport const render = () => q"), f('lib/cdn.js', "export * from 'https://esm.sh/d3'")])).toEqual([])
    expect(lintModuleBindings([f('index.js', "import { q } from './lib/bad.js'\nexport const render = () => q"), f('lib/bad.js', 'export const q = (')])).toEqual([])
  })

  it('reaches the verifier', () => {
    const files = [f('index.js', "import { nope } from './a.js'\nexport const render = () => nope"), f('a.js', 'export const yes = 1')]
    expect(lintWidgetCode(files[0]!.code, undefined, files).join('\n')).toContain('does not export it')
  })
})

describe('writeFeedback', () => {
  it('is empty for a healthy change and for files that are not modules', () => {
    expect(writeFeedback('a.js', 'export const a = 2', 'export const a = 1')).toBe('')
    expect(writeFeedback('README.md', '# (', '')).toBe('')
  })
  it('shows the broken lines', () => {
    const out = writeFeedback('index.js', BROKEN)
    expect(out).toContain('does not parse now')
    expect(out).toContain('    3→  ctx.root')
  })
  it('names what the edit removed while the file still uses it', () => {
    expect(writeFeedback('a.js', 'export const r = () => total(1)', 'const total = (n) => n\nexport const r = () => total(1)')).toContain('`total` (still used at line 1)')
  })
})

it('parseModule never throws', () => {
  expect(parseModule('\u0000{{{').error).toBeTruthy()
})
