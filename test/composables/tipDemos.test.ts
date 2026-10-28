// @vitest-environment node
// The tip toast's Try walk-throughs (app/tips/demos.ts). The table is data, so
// what can rot is its wiring: a demo for a tip that no longer exists, an alias
// pointing at nothing, a step with no copy (the robot would type a raw key path),
// or a tab the panel it names doesn't have.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TIP_CATALOG } from '~/tips/catalog'
import { TIP_DEMOS, TIP_DEMO_ALIASES, tipDemoId } from '~/tips/demos'
import { isLibraryTab } from '~/composables/library/useWidgetLibrary'
import { isSettingsTab } from '~/composables/settings/useSettings'
import { isConnectionsTab } from '~/connections/connectionCatalog'

type Json = { [k: string]: unknown }

// Read through fs: imported locale JSON arrives as a compiled message AST in tests.
function tipsLocale(locale: string): Json {
  const raw = JSON.parse(readFileSync(join(process.cwd(), `i18n/locales/${locale}/tips.json`), 'utf8')) as Json
  return raw.tips as Json
}

function at(root: Json, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => (node as Json | undefined)?.[key], root)
}

const TIP_IDS = new Set(TIP_CATALOG.map(tip => tip.id))

describe('tip demos', () => {
  it('only demonstrates tips that exist', () => {
    for (const id of Object.keys(TIP_DEMOS)) expect(TIP_IDS.has(id), id).toBe(true)
  })

  it('resolves every alias to a tip that has a demo', () => {
    for (const [from, to] of Object.entries(TIP_DEMO_ALIASES)) {
      expect(TIP_IDS.has(from), from).toBe(true)
      expect(TIP_DEMOS[to]?.length, `${from} → ${to}`).toBeGreaterThan(0)
      expect(tipDemoId(from)).toBe(to)
    }
  })

  it('has no Try for tips with nothing on screen to point at', () => {
    expect(tipDemoId('sandboxNoNetwork')).toBeNull()
    expect(tipDemoId('linkJsonSafe')).toBeNull()
    expect(tipDemoId('no-such-tip')).toBeNull()
  })

  it('keeps every demo short, with unique step ids', () => {
    for (const [id, steps] of Object.entries(TIP_DEMOS)) {
      expect(steps.length, id).toBeGreaterThan(0)
      expect(steps.length, id).toBeLessThanOrEqual(3)
      expect(new Set(steps.map(s => s.id)).size, id).toBe(steps.length)
    }
  })

  it('only switches tabs the named panel actually has', () => {
    for (const [id, steps] of Object.entries(TIP_DEMOS)) {
      for (const step of steps) {
        if (!step.tab) continue
        const where = `${id}.${step.id}`
        if (step.panel === 'library') expect(isLibraryTab(step.tab), where).toBe(true)
        else if (step.panel === 'settings') expect(isSettingsTab(step.tab), where).toBe(true)
        else if (step.panel === 'connectors') expect(isConnectionsTab(step.tab), where).toBe(true)
        else expect.fail(`${where}: a tab on a panel the demo host can't switch (${step.panel})`)
      }
    }
  })

  it.each(['en', 'es'])('narrates every step in %s', (locale) => {
    const tips = tipsLocale(locale)
    expect(typeof at(tips, 'try'), 'tips.try').toBe('string')
    expect(typeof at(tips, 'demo.done'), 'tips.demo.done').toBe('string')
    for (const [id, steps] of Object.entries(TIP_DEMOS)) {
      for (const step of steps) {
        const copy = at(tips, `demos.${id}.${step.id}`)
        expect(typeof copy === 'string' && copy.length > 0, `tips.demos.${id}.${step.id}`).toBe(true)
      }
    }
  })

  it.each(['en', 'es'])('carries no orphaned %s demo copy', (locale) => {
    const demos = at(tipsLocale(locale), 'demos') as Record<string, Json>
    for (const [id, steps] of Object.entries(demos)) {
      const known = new Set((TIP_DEMOS[id] ?? []).map(s => s.id))
      for (const stepId of Object.keys(steps)) expect(known.has(stepId), `tips.demos.${id}.${stepId}`).toBe(true)
    }
  })
})
