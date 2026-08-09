// @vitest-environment node
//
// LIVE check that the built-in examples still have data to show.
//
// The ten starter widgets are the first thing a new account sees, and every one of them
// reads a public keyless API. When one of those APIs moves, renames a field or simply
// dies, nothing in this repo changes — the widget just renders an error on somebody's
// first day, and we find out from them. This is the alarm for that.
//
// It is DERIVED, not hand-maintained: the endpoints come out of the committed widget
// code itself, so a widget that starts calling somewhere new is covered the moment it is
// pulled, and one that stops calling an API stops being checked for it. Nothing to keep
// in sync.
//
// What it asserts is deliberately weak per URL — reachable, and not a server error.
// Most calls in the pack are templated (`...?latitude=${lat}`), so the checkable part is
// the prefix, and a prefix legitimately answers 400 for the missing half. "The host is
// gone / the path 404s / the service is down" is the failure this catches, and it is the
// one that actually happens.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LIVE, NET, liveGet } from './liveHelpers'
import { parseTemplate } from '~/onboarding/starterPack'

const WIDGETS = resolve(process.cwd(), 'starter/widgets')

/** The active version's code for every committed example. */
function activeCode(): { slug: string; code: string }[] {
  if (!existsSync(WIDGETS)) return []
  const out: { slug: string; code: string }[] = []
  for (const entry of readdirSync(WIDGETS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = resolve(WIDGETS, entry.name)
    const templatePath = resolve(dir, 'template.json')
    if (!existsSync(templatePath)) continue
    const template = parseTemplate(JSON.parse(readFileSync(templatePath, 'utf8')))
    if (!template) continue
    const active = template.versions.find((v) => v.id === template.activeVersionId)
      ?? template.versions[template.versions.length - 1]
    const path = active && resolve(dir, active.file)
    if (path && existsSync(path)) out.push({ slug: entry.name, code: readFileSync(path, 'utf8') })
  }
  return out
}

/**
 * Every https endpoint a widget's code names, cut at the first interpolation.
 *
 * A widget builds most URLs from state (`${lat}`, `${symbol}`), so the literal prefix is
 * what can be checked. Anything shorter than an origin plus a path is dropped: probing a
 * bare host proves nothing about the endpoint the widget actually calls.
 */
function endpointsIn(code: string): string[] {
  const found = new Set<string>()
  for (const match of code.matchAll(/https:\/\/[^\s'"`)\\]+/g)) {
    const url = match[0]!.split('${')[0]!.replace(/[?&]$/, '')
    try {
      const parsed = new URL(url)
      // Skip the module CDNs — a widget importing esm.sh is not a data source, and
      // those are already exercised by every run of the app.
      if (/esm\.sh|jsdelivr|unpkg|cdnjs/.test(parsed.host)) continue
      if (parsed.pathname === '/' && !parsed.search) continue
      found.add(url)
    } catch {
      // A fragment that isn't a URL once truncated (a template that starts
      // interpolating inside the host) — nothing to check.
    }
  }
  return [...found]
}

const targets = activeCode().flatMap(({ slug, code }) =>
  endpointsIn(code).map((url) => ({ slug, url }))
)

describe.runIf(LIVE)('live: the data behind the built-in examples', () => {
  it('the pack names at least one endpoint to check', () => {
    // A pack that reads nothing is either not captured yet or a mistake worth seeing;
    // either way, silently checking zero URLs is what this guards against.
    expect(activeCode().length, 'no examples committed yet').toBeGreaterThan(0)
    expect(targets.length).toBeGreaterThan(0)
  })

  it.each(targets)('$slug → $url', NET, async ({ url }) => {
    const { status } = await liveGet(url)
    expect(status, `upstream returned ${status}`).toBeLessThan(500)
    expect(status, 'endpoint is gone').not.toBe(404)
    expect(status, 'endpoint now needs a key').not.toBe(401)
    expect(status, 'endpoint now needs a key').not.toBe(403)
  })
})
