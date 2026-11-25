// The example categories — what the onboarding's "what are you into?" grid offers,
// and what each pick puts on a screen.
//
// The catalogue is hand-curated, so what can drift is the curation against the
// folders: a template added under starter/ without being filed would silently never
// seed, and a slug renamed on disk would silently drop out of its screen. Both fail
// here instead. The layout half is pinned geometrically: every screen is tiled
// gapless and overlap-free whatever its count.

import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  CATEGORY_GROUPS,
  seededSlugs,
  DEFAULT_CATEGORY_IDS,
  EXAMPLE_WORKSPACES,
  MAX_SCREENS_PER_WORKSPACE,
  MAX_WIDGETS_PER_SCREEN,
  planExampleWorkspaces,
  MAX_PER_SCREEN,
  TEMPLATE_CATEGORIES,
  categoryById,
  categoryGrid,
  categoryManifest,
  countExamples,
  normalizeCategoryIds
} from '~/onboarding/templateCategories'

const PACK = resolve(process.cwd(), 'starter')

function slugsIn(folder: 'widgets' | 'templates'): string[] {
  const root = resolve(PACK, folder)
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(resolve(root, e.name, 'template.json')))
    .map((e) => e.name)
}

/** Read through fs: a locale JSON imported in a test is a message AST, not strings. */
function locale(code: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), 'i18n/locales', code, 'account.json'), 'utf8')).account
}

describe('the category catalogue', () => {
  const filed = TEMPLATE_CATEGORIES.flatMap((c) => c.slugs)
  const onDisk = [...slugsIn('widgets'), ...slugsIn('templates')]

  it('files every example on disk exactly once', () => {
    expect(new Set(filed).size, 'a slug is filed under two categories').toBe(filed.length)
    for (const slug of onDisk) expect(filed, `${slug} has a folder but no category`).toContain(slug)
  })

  it('files nothing that has no folder', () => {
    for (const slug of filed) expect(onDisk, `${slug} is filed but has no folder`).toContain(slug)
  })

  it('has unique ids, a known section, and a screen-sized list for each', () => {
    const ids = TEMPLATE_CATEGORIES.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const c of TEMPLATE_CATEGORIES) {
      expect(CATEGORY_GROUPS).toContain(c.group)
      expect(c.slugs.length, `${c.id} is empty`).toBeGreaterThan(0)
      expect(c.slugs.length, `${c.id} would not fit one screen`).toBeLessThanOrEqual(MAX_PER_SCREEN)
      expect(c.icon).toMatch(/^i-lucide-/)
      expect(c.hue).toMatch(/^#[0-9a-f]{6}$/)
    }
    // Every section has something in it.
    for (const group of CATEGORY_GROUPS) {
      expect(TEMPLATE_CATEGORIES.some((c) => c.group === group), `${group} is empty`).toBe(true)
    }
  })

  it('defaults to categories that exist', () => {
    expect(DEFAULT_CATEGORY_IDS.length).toBeGreaterThan(0)
    for (const id of DEFAULT_CATEGORY_IDS) expect(categoryById(id), id).toBeTruthy()
  })

  it.each(['en', 'es'])('has %s copy for every category and section', (code) => {
    const copy = locale(code).templateCategories as Record<string, Record<string, string>>
    for (const c of TEMPLATE_CATEGORIES) {
      for (const field of ['name', 'blurb', 'idea']) {
        expect(copy[c.id]?.[field], `${code}: templateCategories.${c.id}.${field}`).toBeTruthy()
      }
    }
    for (const group of CATEGORY_GROUPS) {
      expect(copy.groups?.[group], `${code}: templateCategories.groups.${group}`).toBeTruthy()
    }
  })
})

describe('picks', () => {
  it('drops unknown ids and duplicates, and keeps catalogue order', () => {
    expect(normalizeCategoryIds(['games', 'nope', 'trading', 'games'])).toEqual(['trading', 'games'])
    expect(normalizeCategoryIds(undefined)).toEqual([])
  })

  it('counts the examples the picks would add', () => {
    expect(countExamples([])).toBe(0)
    expect(countExamples(['games', 'trading'])).toBe(
      seededSlugs(categoryById('games')!).length + seededSlugs(categoryById('trading')!).length
    )
    expect(countExamples(TEMPLATE_CATEGORIES.map((c) => c.id))).toBe(
      TEMPLATE_CATEGORIES.reduce((n, c) => n + seededSlugs(c).length, 0)
    )
  })

  it('becomes one screen per category, each placing its examples in order', () => {
    const manifest = categoryManifest(['health', 'trading'])
    expect(manifest.workspace?.icon).toBeTruthy()
    expect(manifest.screens.map((s) => s.key)).toEqual(['trading', 'health'])
    expect(manifest.screens[1]!.widgets.map((w) => w.slug)).toEqual([...categoryById('health')!.slugs])
  })
})

describe('categoryGrid', () => {
  it('returns nothing for nothing', () => {
    expect(categoryGrid(0)).toEqual([])
  })

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('tiles %i boxes gapless and without overlaps', (n) => {
    const boxes = categoryGrid(n)
    expect(boxes).toHaveLength(n)
    let area = 0
    for (const b of boxes) {
      expect(b.fx).toBeGreaterThanOrEqual(0)
      expect(b.fy).toBeGreaterThanOrEqual(0)
      expect(b.fx + b.fw).toBeLessThanOrEqual(1 + 1e-9)
      expect(b.fy + b.fh).toBeLessThanOrEqual(1 + 1e-9)
      area += b.fw * b.fh
    }
    // Full coverage: the boxes don't overlap (below) and their areas add up to the screen.
    expect(area).toBeCloseTo(1, 9)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = boxes[i]!
        const b = boxes[j]!
        const overlaps = a.fx < b.fx + b.fw - 1e-9 && b.fx < a.fx + a.fw - 1e-9
          && a.fy < b.fy + b.fh - 1e-9 && b.fy < a.fy + a.fh - 1e-9
        expect(overlaps, `boxes ${i} and ${j} overlap at n=${n}`).toBe(false)
      }
    }
  })

  it('gives the lead example the bigger slot when a split is uneven', () => {
    // Three: one tall lead and two stacked beside it.
    expect(categoryGrid(3)[0]).toEqual({ fx: 0, fy: 0, fw: 0.5, fh: 1 })
    // Five: three across the top, two across the bottom.
    const five = categoryGrid(5)
    expect(five.filter((b) => b.fy === 0)).toHaveLength(3)
    expect(five[0]!.fw).toBeLessThan(five[4]!.fw)
  })
})

describe('example workspaces', () => {
  it('files every category in exactly one of 8-10 themed workspaces', () => {
    expect(EXAMPLE_WORKSPACES.length).toBeGreaterThanOrEqual(8)
    expect(EXAMPLE_WORKSPACES.length).toBeLessThanOrEqual(10)
    const filed = EXAMPLE_WORKSPACES.flatMap((w) => w.categories).sort()
    expect(filed).toEqual(TEMPLATE_CATEGORIES.map((c) => c.id).sort())
  })

  it('plans 1-8 screens of 1-6 widgets, covering every example once', () => {
    const plan = planExampleWorkspaces(TEMPLATE_CATEGORIES.map((c) => c.id))
    expect(plan.length).toBeGreaterThanOrEqual(8)
    for (const ws of plan) {
      expect(ws.screens.length).toBeGreaterThanOrEqual(1)
      expect(ws.screens.length).toBeLessThanOrEqual(MAX_SCREENS_PER_WORKSPACE)
      for (const s of ws.screens) {
        expect(s.slugs.length).toBeGreaterThanOrEqual(1)
        expect(s.slugs.length).toBeLessThanOrEqual(MAX_WIDGETS_PER_SCREEN)
      }
    }
    const all = plan.flatMap((w) => w.screens.flatMap((s) => s.slugs))
    expect(all.sort()).toEqual(TEMPLATE_CATEGORIES.flatMap((c) => seededSlugs(c)).sort())
  })

  it('only plans the picked categories and drops empty workspaces', () => {
    const plan = planExampleWorkspaces(['games'])
    expect(plan.map((w) => w.id)).toEqual(['play'])
    expect(plan[0]!.screens.every((s) => s.categoryId === 'games')).toBe(true)
  })
})

describe('examples whose source refuses the proxy', () => {
  it('stay filed for the store but are never installed on a new account', async () => {
    const { NOT_SEEDED, TEMPLATE_CATEGORIES: all, categoryManifest: manifestFor, planExampleWorkspaces: plan } = await import('~/onboarding/templateCategories')
    const ids = all.map((c) => c.id)
    const placed = manifestFor(ids).screens.flatMap((s) => s.widgets.map((w) => w.slug))
    const planned = plan(ids).flatMap((w) => w.screens.flatMap((s) => s.slugs))
    for (const slug of NOT_SEEDED) {
      expect(all.some((c) => c.slugs.includes(slug)), `${slug} is still filed`).toBe(true)
      expect(placed, slug).not.toContain(slug)
      expect(planned, slug).not.toContain(slug)
    }
  })
})
