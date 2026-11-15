// @vitest-environment node
// The tour and the tip demos point at chrome through `data-tour="…"` and
// `data-panel-toggle="…"` selectors. A renamed or deleted anchor does not fail
// anything — the stop just narrates centred with no spotlight — so this guard checks
// that every anchor the script and the demo table name is still stamped somewhere
// in app/.

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TOUR_STOPS } from '~/onboarding/script'
import { TIP_DEMOS } from '~/tips/demos'

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sources(full))
    else if (/\.(vue|ts)$/.test(name)) out.push(full)
  }
  return out
}

const APP = join(process.cwd(), 'app')
// Anchors live in markup, so exclude the script/demo tables that merely name them.
const SKIP = new Set([join(APP, 'onboarding/script.ts'), join(APP, 'tips/demos.ts')])
const CORPUS = sources(APP).filter(f => !SKIP.has(f)).map(f => readFileSync(f, 'utf8')).join('\n')

const allAnchors = [
  ...TOUR_STOPS.flatMap(s => [s.anchor].flat()),
  ...Object.values(TIP_DEMOS).flatMap(steps => steps.flatMap(s => [s.anchor].flat()))
]

function dataAttr(selector: string, attr: string): string | null {
  return selector.match(new RegExp(`\\[${attr}="([^"]+)"\\]`))?.[1] ?? null
}

describe('tour + tip anchors', () => {
  it('stamps every data-tour anchor somewhere in app/', () => {
    const names = new Set(allAnchors.map(a => dataAttr(a, 'data-tour')).filter((n): n is string => !!n))
    expect(names.size).toBeGreaterThan(0)
    for (const name of names) {
      // `toolbar-<id>` is stamped from a template literal in HeaderToolbar.vue
      // (`:data-tour="`toolbar-${btn.id}`"`).
      const dynamic = name.startsWith('toolbar-') ? '`toolbar-${' : null
      const hit = CORPUS.includes(`data-tour="${name}"`) || (dynamic && CORPUS.includes(dynamic))
      expect(hit, `data-tour="${name}"`).toBeTruthy()
    }
  })

  it('only names data-panel-toggle ids the header can stamp', () => {
    // Stamped from the panel registry (`:data-panel-toggle="p.id"`), plus the merged trigger.
    expect(CORPUS).toContain(':data-panel-toggle="p.id"')
    expect(CORPUS).toContain('data-panel-toggle="panels"')
    for (const a of allAnchors) {
      const id = dataAttr(a, 'data-panel-toggle')
      if (id && id !== 'panels') expect(CORPUS, `panel ${id}`).toContain(`'${id}'`)
    }
  })
})
