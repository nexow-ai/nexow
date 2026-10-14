// @vitest-environment node
//
// scripts/bundle-budget.ts — the deploy gate on the first-visit payload. What it must get
// right is WHICH bytes count (what the shell loads up front, not every chunk in the build),
// and that it fails loudly rather than passing on a shell it cannot read.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { evaluate, measure, report, shellAssets, type Budget } from '../../scripts/bundle-budget'

const SHELL = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/_nuxt/entry.abc.css" crossorigin>
<link rel="modulepreload" as="script" crossorigin href="/_nuxt/entry.js">
<link rel="modulepreload" as="script" crossorigin href="/_nuxt/helpers.js">
<link rel="icon" href="/favicon.png">
<link rel="prefetch" as="script" href="/_nuxt/lazy-panel.js">
<link rel="stylesheet" href="https://fonts.example.com/x.css">
<script type="module" src="/_nuxt/entry.js?v=1" crossorigin></script>
</head><body></body></html>`

// Incompressible-ish payloads so gzip size tracks length predictably.
const noise = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 2654435761) % 251))
const FILES: Record<string, Buffer> = {
  '/_nuxt/entry.js': noise(5000),
  '/_nuxt/helpers.js': noise(300),
  '/_nuxt/entry.abc.css': noise(800),
  '/_nuxt/lazy-panel.js': noise(90_000)
}
const read = (p: string) => {
  const b = FILES[p]
  if (!b) throw new Error(`unexpected read of ${p}`)
  return b
}
const gz = (b: Buffer) => gzipSync(b, { level: 9 }).length

describe('shellAssets', () => {
  it('lists the entry script, the preloads and the stylesheets the shell loads up front', () => {
    const a = shellAssets(SHELL)
    expect(a.entry).toEqual(['/_nuxt/entry.js'])
    expect(a.preload).toEqual(['/_nuxt/entry.js', '/_nuxt/helpers.js'])
    expect(a.css).toEqual(['/_nuxt/entry.abc.css'])
  })

  it('ignores prefetch hints and other origins', () => {
    const all = JSON.stringify(shellAssets(SHELL))
    expect(all).not.toContain('lazy-panel')
    expect(all).not.toContain('fonts.example.com')
  })
})

describe('measure', () => {
  it('counts only what the shell loads, and counts a script once', () => {
    const m = measure(SHELL, read)
    expect(m.entryJsGzip).toBe(gz(FILES['/_nuxt/entry.js']!))
    // entry (script AND preload) + helpers — and never the 90 KB lazy chunk
    expect(m.initialJsGzip).toBe(gz(FILES['/_nuxt/entry.js']!) + gz(FILES['/_nuxt/helpers.js']!))
    expect(m.initialCssGzip).toBe(gz(FILES['/_nuxt/entry.abc.css']!))
  })

  it('refuses a document with no module script instead of passing on nothing', () => {
    expect(() => measure('<html><body>hi</body></html>', read)).toThrow(/no <script type="module">/)
  })
})

describe('evaluate / report', () => {
  const budget: Budget = { entryJsGzip: 1000, initialJsGzip: 1100, initialCssGzip: 100 }

  it('passes at or under every ceiling', () => {
    const v = evaluate({ entryJsGzip: 1000, initialJsGzip: 900, initialCssGzip: 50 }, budget)
    expect(v.every((x) => !x.over)).toBe(true)
  })

  it('flags only the metric that is over, one byte past is enough', () => {
    const v = evaluate({ entryJsGzip: 1001, initialJsGzip: 900, initialCssGzip: 50 }, budget)
    expect(v.filter((x) => x.over).map((x) => x.key)).toEqual(['entryJsGzip'])
    expect(v[0]!.slack).toBeLessThan(0)
  })

  it('says OVER BUDGET in the report, and nudges the budget down when there is a lot of room', () => {
    const text = report(evaluate({ entryJsGzip: 2000, initialJsGzip: 500, initialCssGzip: 99 }, budget))
    expect(text).toContain('OVER BUDGET')
    expect(text).toContain('room to lower the budget')
  })
})

describe('perf-budget.json', () => {
  it('carries a positive ceiling for every metric the script checks', () => {
    const b = JSON.parse(readFileSync(new URL('../../perf-budget.json', import.meta.url), 'utf8')) as Budget
    for (const key of ['entryJsGzip', 'initialJsGzip', 'initialCssGzip'] as const) {
      expect(b[key]).toBeGreaterThan(0)
    }
    expect(b.initialJsGzip).toBeGreaterThanOrEqual(b.entryJsGzip)
  })
})
