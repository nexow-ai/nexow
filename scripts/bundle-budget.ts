// Fail a deploy when the first-visit payload outgrows its budget.
//
//   bun scripts/bundle-budget.ts [--dir .output/public] [--budget perf-budget.json]
//
// The dashboard is a client-rendered app: its document is an empty shell, so what a first
// visit must download, parse and run before anything paints IS the entry chunk and the
// scripts/styles the shell names. That is exactly what this measures — read from the built
// index.html, not from a directory listing, so lazy chunks (the connector docs, the starter
// pack, ccxt) never count against it and a chunk that quietly moved INTO the shell does.
// Sizes are gzip level 9, the closest stand-in for what the CDN sends.

import { readFileSync, existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join, resolve } from 'node:path'

export interface Metrics {
  entryJsGzip: number
  initialJsGzip: number
  initialCssGzip: number
}

export interface Budget extends Metrics {
  _note?: string
}

export interface Verdict {
  key: keyof Metrics
  actual: number
  budget: number
  over: boolean
  /** Headroom as a fraction of the budget (negative when over). */
  slack: number
}

/** Local `/_nuxt/...` URLs the shell loads up front: [entry scripts, preloaded scripts, styles]. */
export function shellAssets(html: string): { entry: string[]; preload: string[]; css: string[] } {
  const local = (u: string) => (u.startsWith('/') && !u.startsWith('//') ? u.split(/[?#]/)[0]! : null)
  const grab = (re: RegExp) =>
    [...html.matchAll(re)].map((m) => local(m[1]!)).filter((u): u is string => !!u)
  return {
    entry: grab(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g),
    preload: grab(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g),
    css: grab(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/g)
  }
}

export function measure(html: string, read: (urlPath: string) => Buffer): Metrics {
  const { entry, preload, css } = shellAssets(html)
  if (!entry.length) throw new Error('no <script type="module"> in the shell — is this the built index.html?')
  const gz = (p: string) => gzipSync(read(p), { level: 9 }).length
  const js = [...new Set([...entry, ...preload])]
  return {
    // The largest entry script is the app entry; the rest of the shell's scripts are tiny helpers.
    entryJsGzip: Math.max(...entry.map(gz)),
    initialJsGzip: js.reduce((n, p) => n + gz(p), 0),
    initialCssGzip: [...new Set(css)].reduce((n, p) => n + gz(p), 0)
  }
}

export function evaluate(metrics: Metrics, budget: Budget): Verdict[] {
  return (['entryJsGzip', 'initialJsGzip', 'initialCssGzip'] as const).map((key) => {
    const actual = metrics[key]
    const limit = budget[key]
    return { key, actual, budget: limit, over: actual > limit, slack: (limit - actual) / limit }
  })
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`

export function report(verdicts: Verdict[]): string {
  const lines = ['', '  FIRST-VISIT PAYLOAD (gzip) vs perf-budget.json', '']
  for (const v of verdicts) {
    const status = v.over ? 'OVER BUDGET' : v.slack > 0.15 ? 'ok, room to lower the budget' : 'ok'
    lines.push(`  ${v.key.padEnd(16)} ${kb(v.actual).padStart(11)} / ${kb(v.budget).padStart(11)}   ${status}`)
  }
  lines.push('')
  return lines.join('\n')
}

function main(): void {
  const args = process.argv.slice(2)
  const opt = (name: string, fallback: string) => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] ? args[i + 1]! : fallback
  }
  const dir = resolve(opt('--dir', '.output/public'))
  const budgetPath = resolve(opt('--budget', 'perf-budget.json'))
  const indexPath = join(dir, 'index.html')
  if (!existsSync(indexPath)) {
    console.error(`no ${indexPath} — build first (the shell is prerendered, see routeRules['/'] in nuxt.config.ts)`)
    process.exit(2)
  }
  const budget = JSON.parse(readFileSync(budgetPath, 'utf8')) as Budget
  const metrics = measure(readFileSync(indexPath, 'utf8'), (p) => readFileSync(join(dir, p)))
  const verdicts = evaluate(metrics, budget)
  console.log(report(verdicts))
  const over = verdicts.filter((v) => v.over)
  if (over.length) {
    console.error(
      `Over budget: ${over.map((v) => v.key).join(', ')}. Find what moved into the entry (a static import of a ` +
      'heavy module, an eager import.meta.glob), or — if the growth is intended — raise perf-budget.json in this commit.'
    )
    process.exit(1)
  }
}

if ((import.meta as { main?: boolean }).main) main()
