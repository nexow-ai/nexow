// @vitest-environment node
//
// The phone-first check (server/utils/mcp/quality.ts), calibrated against the real
// widgets: the template library it describes must pass it, and the reference examples
// get_widget_example serves must exist where the server-asset pattern looks for them.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { widgetQualityIssues } from '~~/server/utils/mcp/quality'
import { WIDGET_EXAMPLES, WIDGET_EXAMPLES_PATTERN } from '~~/server/utils/mcp/examples'

const TEMPLATES = join(process.cwd(), 'starter/templates')
const latest = (slug: string) => {
  const files = readdirSync(join(TEMPLATES, slug)).filter(f => /^v\d+\.js$/.test(f)).sort((a, b) => Number(a.slice(1, -3)) - Number(b.slice(1, -3)))
  return readFileSync(join(TEMPLATES, slug, files.at(-1)!), 'utf8')
}

describe('phone-first quality check', () => {
  it('passes the template library it was written from', () => {
    const slugs = readdirSync(TEMPLATES).filter(s => existsSync(join(TEMPLATES, s, 'template.json')))
    expect(slugs.length).toBeGreaterThan(50)
    const flagged = slugs
      .map(slug => ({ slug, issues: widgetQualityIssues([{ path: 'index.js', code: latest(slug) }]) }))
      .filter(r => r.issues.length > 1)
    // A rare template trips one heuristic; none may trip several.
    expect(flagged).toEqual([])
  })

  it('flags a desktop-only widget on every axis it misses', () => {
    const issues = widgetQualityIssues([{ path: 'index.js', code: `export async function render(ctx) {
      const b = document.createElement('button'); b.textContent = 'Go'
      ctx.mount.appendChild(b)
      ctx.mount.addEventListener('mousedown', () => {})
      setInterval(() => {}, 1000)
      requestAnimationFrame(function loop() { requestAnimationFrame(loop) })
    }` }])
    const text = issues.join('\n')
    for (const needle of ['nexow:mobile-ready', 'safe-area', 'touch-action', 'prefers-reduced-motion', 'overscroll-behavior', 'cancelled', 'setInterval', 'ctx.onPause', 'pointer events', '44 px', 'ResizeObserver', 'ctx.onCleanup']) {
      expect(text).toContain(needle)
    }
  })

  it('reads every file of a multi-file tree', () => {
    const issues = widgetQualityIssues([
      { path: 'index.js', code: '// nexow:mobile-ready\nexport async function render(ctx) { ctx.onCleanup(() => {}) }' },
      { path: 'ui/style.js', code: 'export const css = `:root{padding:env(safe-area-inset-top);touch-action:manipulation;overscroll-behavior:contain;-webkit-tap-highlight-color:transparent} @media (prefers-reduced-motion: reduce){}`; new ResizeObserver(() => {})' }
    ])
    expect(issues).toEqual([])
  })
})

describe('reference examples', () => {
  it('lists only templates that exist, with the size they really have', () => {
    for (const e of WIDGET_EXAMPLES) {
      const code = readFileSync(join(TEMPLATES, e.slug, e.file), 'utf8')
      expect(code.length).toBeGreaterThan(1000)
      expect(Math.abs(code.length - e.chars) / e.chars).toBeLessThan(0.05)
      expect(widgetQualityIssues([{ path: 'index.js', code }]).length).toBeLessThanOrEqual(1)
    }
  })

  it('keeps nuxt.config\'s server-asset pattern in step with the list', () => {
    const config = readFileSync(join(process.cwd(), 'nuxt.config.ts'), 'utf8')
    expect(config).toContain(`pattern: '${WIDGET_EXAMPLES_PATTERN}'`)
  })
})
