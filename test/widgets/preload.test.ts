// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cdnPreloadUrls, MAX_PRELOADS } from '~/widgets/preload'
import { sandboxSrcdoc, withModulePreloads, SANDBOX_SRCDOC } from '~/widgets/sandbox'

const f = (code: string, path = 'index.js') => ({ path, code })

describe('which CDN libraries a widget imports', () => {
  it('finds a dynamic import with a string literal', () => {
    expect(cdnPreloadUrls([f("const { createChart } = await import('https://esm.sh/lightweight-charts@4')")])).toEqual([
      'https://esm.sh/lightweight-charts@4'
    ])
  })

  it('finds static imports, default and bare', () => {
    const code = `import { html } from 'https://esm.sh/htm/preact'
import 'https://cdn.jsdelivr.net/npm/some-polyfill@1/dist/index.js'
export async function render(ctx) {}`
    expect(cdnPreloadUrls([f(code)])).toEqual([
      'https://esm.sh/htm/preact',
      'https://cdn.jsdelivr.net/npm/some-polyfill@1/dist/index.js'
    ])
  })

  it('reports each URL once, in order of appearance', () => {
    const code = `await import("https://esm.sh/a@1"); await import("https://esm.sh/b@1"); await import("https://esm.sh/a@1")`
    expect(cdnPreloadUrls([f(code)])).toEqual(['https://esm.sh/a@1', 'https://esm.sh/b@1'])
  })

  it('ignores origins the sandbox does not allow scripts from', () => {
    const code = `await import('https://evil.example/x.js'); await import('http://esm.sh/insecure'); await import('https://esm.sh/ok@1')`
    expect(cdnPreloadUrls([f(code)])).toEqual(['https://esm.sh/ok@1'])
  })

  it('ignores specifiers that are not plain literals', () => {
    const code = "const v = '4'; await import(`https://esm.sh/lib@${v}`); await import('https://esm.sh/' + name)"
    expect(cdnPreloadUrls([f(code)])).toEqual([])
  })

  it('ignores imports of things that are not scripts', () => {
    const code = `await import('https://esm.sh/leaflet@1.9.4/dist/leaflet.css'); await import('https://esm.sh/data@1/x.json')`
    expect(cdnPreloadUrls([f(code)])).toEqual([])
  })

  it('does not read imports out of comments', () => {
    const code = `// await import('https://esm.sh/old@1')
/* import 'https://esm.sh/older@1' */
await import('https://esm.sh/live@1')`
    expect(cdnPreloadUrls([f(code)])).toEqual(['https://esm.sh/live@1'])
  })

  it('reads every file of a tree, entry first, and skips non-code files', () => {
    const files = [
      f("await import('https://esm.sh/entry-lib@1')", 'index.js'),
      f("await import('https://esm.sh/helper-lib@1')", 'lib/helper.js'),
      f("await import('https://esm.sh/in-the-readme@1')", 'docs/README.md')
    ]
    expect(cdnPreloadUrls(files)).toEqual(['https://esm.sh/entry-lib@1', 'https://esm.sh/helper-lib@1'])
  })

  it('caps the number of hints', () => {
    const code = Array.from({ length: 12 }, (_, i) => `await import('https://esm.sh/lib${i}@1');`).join('\n')
    expect(cdnPreloadUrls([f(code)])).toHaveLength(MAX_PRELOADS)
  })
})

describe('preload hints in the sandbox document', () => {
  it('adds modulepreload and preconnect hints right after the CSP, before any other markup', () => {
    const doc = withModulePreloads(SANDBOX_SRCDOC, ['https://esm.sh/lightweight-charts@4', 'https://cdn.jsdelivr.net/npm/x@1/y.js'])
    expect(doc).toContain('<link rel="preconnect" href="https://esm.sh" crossorigin>')
    expect(doc).toContain('<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>')
    expect(doc).toContain('<link rel="modulepreload" href="https://esm.sh/lightweight-charts@4">')
    const csp = doc.indexOf('Content-Security-Policy')
    expect(csp).toBeGreaterThan(-1)
    expect(doc.indexOf('rel="modulepreload"')).toBeGreaterThan(csp)
    expect(doc.indexOf('rel="modulepreload"')).toBeLessThan(doc.indexOf('<style>'))
  })

  it('is the plain document when there is nothing to hint', () => {
    expect(withModulePreloads(SANDBOX_SRCDOC, [])).toBe(SANDBOX_SRCDOC)
    expect(sandboxSrcdoc()).toBe(sandboxSrcdoc({ preloads: [] }))
  })

  it('cannot be made to emit markup or reach a new origin, whatever it is handed', () => {
    const doc = withModulePreloads(SANDBOX_SRCDOC, [
      'https://evil.example/x.js',
      'javascript:alert(1)',
      'https://esm.sh/a"><script>alert(1)</script>',
      'not a url'
    ])
    expect(doc).not.toContain('evil.example')
    expect(doc).not.toContain('<script>alert(1)')
    expect(doc).not.toContain('javascript:')
    // the one URL on an allowed origin survives, escaped
    expect(doc).toContain('rel="modulepreload"')
    expect(doc).not.toContain('"><script')
  })

  it('keeps a "$" in a URL literal (it is not a replacement pattern)', () => {
    const doc = withModulePreloads(SANDBOX_SRCDOC, ["https://esm.sh/pkg@1?x=$&y=$'z"])
    expect(doc).toContain('x=$&amp;y=$%27z')
  })

  it('composes with the mobile fill-root stylesheet', () => {
    const doc = sandboxSrcdoc({ fillRootChild: true, preloads: ['https://esm.sh/a@1'] })
    expect(doc).toContain('rel="modulepreload"')
    expect(doc.length).toBeGreaterThan(sandboxSrcdoc({ fillRootChild: true }).length)
  })
})
