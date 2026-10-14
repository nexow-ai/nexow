// The dashboard shell ('/') is prerendered to a static file, and a static file is served by
// the platform's asset layer without ever reaching the worker — so the framing/sniffing
// headers that nuxt.config.ts sets for '/**' via routeRules do NOT apply to it. They are
// repeated for '/' in public/_headers. Two copies of a security policy drift, and the drift
// here is silent (the shell just becomes frameable), so this fails the moment they differ.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

/** `'name': 'value'` pairs from the `'/**'` routeRules block of nuxt.config.ts. */
function routeRuleHeaders(): Record<string, string> {
  const config = read('../../nuxt.config.ts')
  const start = config.indexOf("'/**': {")
  expect(start).toBeGreaterThan(-1)
  const open = config.indexOf('headers: {', start)
  const close = config.indexOf('}', open)
  const block = config.slice(open, close)
  const out: Record<string, string> = {}
  for (const m of block.matchAll(/'([a-z-]+)':\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1]!.toLowerCase()] = (m[2] ?? m[3])!
  }
  return out
}

/** Headers listed under the `/` rule of public/_headers. */
function staticHeaders(): Record<string, string> {
  const lines = read('../../public/_headers').split('\n')
  const out: Record<string, string> = {}
  let inRoot = false
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    if (!raw.startsWith(' ') && !raw.startsWith('\t')) {
      inRoot = raw.trim() === '/'
      continue
    }
    if (!inRoot) continue
    const i = raw.indexOf(':')
    out[raw.slice(0, i).trim().toLowerCase()] = raw.slice(i + 1).trim()
  }
  return out
}

describe('security headers on the prerendered shell', () => {
  it('reads the routeRules headers it is compared against', () => {
    expect(Object.keys(routeRuleHeaders()).sort()).toEqual([
      'content-security-policy',
      'referrer-policy',
      'x-content-type-options',
      'x-frame-options'
    ])
  })

  it('public/_headers repeats every header routeRules sets for /**, with the same value', () => {
    expect(staticHeaders()).toEqual(routeRuleHeaders())
  })

  it('still forbids framing the shell', () => {
    const h = staticHeaders()
    expect(h['content-security-policy']).toBe("frame-ancestors 'none'")
    expect(h['x-frame-options']).toBe('DENY')
  })
})
