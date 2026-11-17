// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  MAX_LINKED_BYTES,
  importsOf,
  linkWidgetFiles,
  linkableFiles,
  moduleDataUrl,
  resolvePath,
  specifierFor
} from '~/widgets/moduleGraph'
import { ENTRY_PATH, versionFiles } from '~/widgets/files'
import { STARTER_PERSISTENCE_PATCHES } from '~/widgets/starterPersistencePatches'

const f = (path: string, code: string) => ({ path, code })
const decode = (url: string) => {
  const b64 = url.slice(url.indexOf('base64,') + 7)
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))
}

describe('importsOf', () => {
  it('finds static, side-effect, re-export and dynamic specifiers', () => {
    const code = [
      "import a from './a.js'",
      "import { b } from './lib/b.js'",
      "import './side.js'",
      "export { c } from './c.js'",
      "export * from './d.js'",
      "const m = await import('./dyn.js')"
    ].join('\n')
    expect(importsOf(code).map((r) => r.specifier))
      .toEqual(['./a.js', './lib/b.js', './side.js', './c.js', './d.js', './dyn.js'])
  })

  it('reports the span of the string CONTENTS, so a rewrite can splice in place', () => {
    const code = "import x from './a.js'"
    const [ref] = importsOf(code)
    expect(code.slice(ref!.start, ref!.end)).toBe('./a.js')
  })

  it('ignores import-like text inside strings, comments and regexes', () => {
    // Every one of these breaks a regex-based implementation.
    const code = [
      "const s = \"import x from './fake.js'\"",
      "// import y from './comment.js'",
      "/* import z from './block.js' */",
      "const re = /import .* from '.\\/regex.js'/",
      "const t = `import q from './tpl.js'`",
      "import real from './real.js'"
    ].join('\n')
    expect(importsOf(code).map((r) => r.specifier)).toEqual(['./real.js'])
  })

  it('does not mistake an identifier or property for the keyword', () => {
    const code = "const important = 1\nobj.import = 2\nconst exported = './no.js'\nimport ok from './yes.js'"
    expect(importsOf(code).map((r) => r.specifier)).toEqual(['./yes.js'])
  })

  it('leaves an interpolated dynamic import alone rather than guessing', () => {
    const code = 'const m = await import(`./${name}.js`)'
    expect(importsOf(code)).toEqual([])
  })

  it('handles a multi-line import clause', () => {
    const code = 'import {\n  a,\n  b\n} from "./multi.js"'
    expect(importsOf(code).map((r) => r.specifier)).toEqual(['./multi.js'])
  })

  it('sees CDN specifiers too (the linker filters them, not the scanner)', () => {
    const code = "import * as d3 from 'https://esm.sh/d3@7'"
    expect(importsOf(code).map((r) => r.specifier)).toEqual(['https://esm.sh/d3@7'])
  })
})

describe('resolvePath', () => {
  it('resolves against the importer directory', () => {
    expect(resolvePath('index.js', './lib/a.js')).toBe('lib/a.js')
    expect(resolvePath('lib/a.js', './b.js')).toBe('lib/b.js')
    expect(resolvePath('lib/deep/a.js', '../b.js')).toBe('lib/b.js')
  })

  it('refuses to escape the repo root', () => {
    expect(resolvePath('index.js', '../outside.js')).toBeNull()
    expect(resolvePath('lib/a.js', '../../../etc/passwd.js')).toBeNull()
  })

  it('returns null for a non-relative specifier', () => {
    expect(resolvePath('index.js', 'https://esm.sh/d3')).toBeNull()
    expect(resolvePath('index.js', '@w/a.js')).toBeNull()
  })
})

describe('moduleDataUrl', () => {
  it('round-trips non-ASCII source', () => {
    const src = 'export const L = "café ✅ 日本語 🚀"'
    expect(decode(moduleDataUrl(src))).toBe(src)
  })

  it('round-trips a large module without blowing the call stack', () => {
    const src = `export const BIG = "${'x'.repeat(300_000)}"`
    expect(decode(moduleDataUrl(src))).toBe(src)
  })

  it('is base64, which is ~1.33x rather than percent-encoding\'s ~2x', () => {
    const src = 'export function render(ctx) { const a = { b: 1, c: 2 }; return a }'.repeat(50)
    const b64 = moduleDataUrl(src).length
    const pct = ('data:text/javascript;charset=utf-8,' + encodeURIComponent(src)).length
    expect(b64).toBeLessThan(pct)
  })
})

describe('linkWidgetFiles', () => {
  it('injects NO import map for a single-file widget', () => {
    // The common case must stay byte-for-byte on the old runtime path.
    const r = linkWidgetFiles(versionFiles({ code: 'export function render(){}' }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.linked.imports).toBeUndefined()
    expect(decode(r.linked.entryUrl)).toBe('export function render(){}')
  })

  it('rewrites relative specifiers to bare @w/ keys and maps every file', () => {
    const r = linkWidgetFiles([
      f(ENTRY_PATH, "import { fmt } from './lib/fmt.js'\nexport function render(){ fmt() }"),
      f('lib/fmt.js', 'export function fmt(){}')
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(decode(r.linked.entryUrl)).toContain(`from '${specifierFor('lib/fmt.js')}'`)
    expect(Object.keys(r.linked.imports!).sort()).toEqual(['@w/index.js', '@w/lib/fmt.js'])
  })

  it('gives a shared file ONE url, so the module map yields one instance', () => {
    const r = linkWidgetFiles([
      f(ENTRY_PATH, "import './b.js'\nimport './c.js'"),
      f('b.js', "import './shared.js'"),
      f('c.js', "import './shared.js'"),
      f('shared.js', 'export let n = 0')
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const shared = r.linked.imports!['@w/shared.js']
    expect(decode(r.linked.imports!['@w/b.js']!)).toContain('@w/shared.js')
    expect(decode(r.linked.imports!['@w/c.js']!)).toContain('@w/shared.js')
    // Both resolve through the same map key to the same URL — that identity is what
    // keeps `shared.js` a single module instance.
    expect(shared).toBeTruthy()
  })

  it('supports an import CYCLE, which nested data: URLs cannot express', () => {
    const r = linkWidgetFiles([
      f(ENTRY_PATH, "import { b } from './b.js'\nexport const a = 1"),
      f('b.js', "import { a } from './index.js'\nexport const b = 2")
    ])
    expect(r.ok).toBe(true)
  })

  it('leaves CDN imports untouched', () => {
    const r = linkWidgetFiles([f(ENTRY_PATH, "import * as d3 from 'https://esm.sh/d3@7'\nexport function render(){}")])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(decode(r.linked.entryUrl)).toContain("'https://esm.sh/d3@7'")
  })

  it('fails with a readable reason when an import does not resolve', () => {
    const r = linkWidgetFiles([f(ENTRY_PATH, "import './missing.js'\nexport function render(){}")])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('missing.js')
  })

  it('names the extension rule when the specifier has none', () => {
    const r = linkWidgetFiles([
      f(ENTRY_PATH, "import { fmt } from './lib/fmt'\nexport function render(){}"),
      f('lib/fmt.js', 'export function fmt(){}')
    ])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toMatch(/must include the file extension/)
  })

  it('fails when there is no entry file', () => {
    const r = linkWidgetFiles([f('chart.js', 'export function render(){}')])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain(ENTRY_PATH)
  })

  it('refuses a payload past the size guard', () => {
    const big = 'x'.repeat(400_000)
    const r = linkWidgetFiles([
      f(ENTRY_PATH, `import './a.js'\nexport const A = "${big}"`),
      f('a.js', `export const B = "${big}"`)
    ])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toMatch(/too large to run/)
    expect(MAX_LINKED_BYTES).toBeGreaterThan(0)
  })

  it('ignores markdown entirely — a doc must never stop a widget booting', () => {
    // The exact shape that used to break a widget: a README whose code SAMPLE imports a
    // module that is not in the tree (or is no longer). It is prose, not a module.
    const readme = '# Chart\n\n```js\nimport { fmt } from "./lib/format.js"\n```\n'
    const r = linkWidgetFiles([
      f(ENTRY_PATH, 'export function render(){}'),
      f('README.md', readme),
      f('docs/api.md', '# API\n\n```js\nimport x from "./gone.js"\n```\n')
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // And it is not in the import map either: nothing could ever import it, and its
    // bytes would be charged against the link budget for no reason.
    expect(r.linked.imports).toBeUndefined()
    expect(decode(r.linked.entryUrl)).toBe('export function render(){}')
  })

  it('still links the .js half of a documented multi-file widget', () => {
    const r = linkWidgetFiles([
      f(ENTRY_PATH, 'import { fmt } from "./lib/format.js"\nexport function render(){ fmt() }'),
      f('lib/format.js', 'export const fmt = () => 1'),
      f('README.md', '# Widget')
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(Object.keys(r.linked.imports ?? {})).toEqual(['@w/index.js', '@w/lib/format.js'])
  })

  it('linkableFiles is the one definition of "what reaches the document"', () => {
    // frameKey reads it too: two trees differing only in their README must produce the
    // same running frame, or every doc update would throw away a live widget.
    const tree = [f(ENTRY_PATH, 'x'), f('README.md', '# a'), f('lib/a.js', 'y'), f('docs/b.md', '# b')]
    expect(linkableFiles(tree).map((x) => x.path)).toEqual([ENTRY_PATH, 'lib/a.js'])
  })

  it('a widget of nothing but docs has no code to run', () => {
    const r = linkWidgetFiles([f('README.md', '# Widget')])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toMatch(/no code yet/)
  })

  it('round-trips real starters byte-for-byte except the explicitly audited legacy persistence fixes', () => {
    // Exact older starters now execute their verified fixed program; their
    // stored historical source stays intact. All other source remains a byte
    // identity, which still catches a scanner that mangles a string.
    const root = join(process.cwd(), 'starter', 'widgets')
    let checked = 0
    for (const slug of readdirSync(root)) {
      for (const file of readdirSync(join(root, slug))) {
        if (!/^v\d+\.js$/.test(file)) continue
        const code = readFileSync(join(root, slug, file), 'utf8')
        const r = linkWidgetFiles(versionFiles({ code }))
        expect(r.ok, `${slug}/${file}`).toBe(true)
        if (!r.ok) continue
        const patch = STARTER_PERSISTENCE_PATCHES.find(item => item.form === 'raw' && item.source === `starter/widgets/${slug}/${file}`)
        const expected = patch ? readFileSync(join(process.cwd(), patch.target), 'utf8') : code
        expect(decode(r.linked.entryUrl), `${slug}/${file}`).toBe(expected)
        checked++
      }
    }
    expect(checked).toBeGreaterThanOrEqual(30)
  })
})

// A string is not an import. Each of these failed to link, or bought a builder a bogus repair
// round, with a missing-file error about a file nothing ever imported.
describe('what counts as an import', () => {
  const tree = (code: string) => [{ path: 'index.js', code }]
  const links = (code: string) => linkWidgetFiles(tree(`export async function render() {}\n${code}`)).ok

  it.each([
    ['an exported constant', "export const NAME = './not-a-module.js'"],
    ['a function whose text says from', "export function say(x) { return `moved from './y.js' to ${x}` }"],
    ['a function with from in a quoted string', "export function say() { return \"moved from './y.js'\" }"],
    ['a default export of a string', "export default './y.js'"],
    ['a class with from in it', "export class A { from() { return './y.js' } }"],
    ['import.meta', "export const u = import.meta.url + './y.js'"]
  ])('does not read %s as one', (_label, code) => {
    expect(links(code)).toBe(true)
  })

  it('still reads every real form', () => {
    const files = [
      { path: 'index.js', code: "import a from './a.js'\nimport * as b from './b.js'\nimport { c,\n  d } from './c.js'\nimport './s.js'\nexport { e } from './e.js'\nexport * from './f.js'\nexport * as g from './g.js'\nexport async function render() { await import('./h.js') }" },
      ...['a', 'b', 'c', 's', 'e', 'f', 'g', 'h'].map((n) => ({ path: `${n}.js`, code: 'export default 1; export const c = 1, d = 2, e = 3' }))
    ]
    const linked = linkWidgetFiles(files)
    expect(linked.ok ? null : linked.error).toBeNull()
    // Take one away and the link has to notice, for every form.
    for (const missing of ['a', 'b', 'c', 's', 'e', 'f', 'g', 'h']) {
      const out = linkWidgetFiles(files.filter((f) => f.path !== `${missing}.js`))
      expect(out.ok, missing).toBe(false)
    }
  })
})
