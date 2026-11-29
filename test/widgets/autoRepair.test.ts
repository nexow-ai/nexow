// @vitest-environment node
//
// The auto-repair entitlement — the rules that let the app spend ONE automatic
// chat turn on a widget that crashes right after an AI build, and never more.
// Every test here is a bound on automatic spending: a wrong answer in this file
// is the app paying for turns the user did not ask for.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  AUTO_REPAIR_WINDOW_MS,
  __resetAutoRepair,
  autoRepairEligible,
  autoRepairPrompt,
  claimAutoRepair,
  clearAutoRepair,
  markAiBuild,
  themeRepairFindings,
  themeRepairPrompt
} from '~/widgets/autoRepair'

const T0 = 1_750_000_000_000

describe('claimAutoRepair', () => {
  beforeEach(() => __resetAutoRepair())

  it('grants exactly one claim for the version an AI build just produced', () => {
    markAiBuild('w1', 'v1', { at: T0 })
    expect(claimAutoRepair('w1', 'v1', T0 + 5_000)).toBe(true)
    // A second error in the same version — even a different message — is not a
    // second automatic turn.
    expect(claimAutoRepair('w1', 'v1', T0 + 6_000)).toBe(false)
  })

  it('refuses a version that was not the last AI build (restored / hand-edited code)', () => {
    markAiBuild('w1', 'v2', { at: T0 })
    expect(claimAutoRepair('w1', 'v1', T0 + 1_000)).toBe(false)
  })

  it('refuses an unmarked widget entirely (nothing was AI-built this session)', () => {
    expect(claimAutoRepair('w-unknown', 'v1', T0)).toBe(false)
  })

  it('refuses once the crash window has passed — a late crash is news for the user', () => {
    markAiBuild('w1', 'v1', { at: T0 })
    expect(claimAutoRepair('w1', 'v1', T0 + AUTO_REPAIR_WINDOW_MS + 1)).toBe(false)
  })

  it('refuses a version built BY an auto-repair turn — repairs never chain', () => {
    markAiBuild('w1', 'v-fixed', { at: T0, auto: true })
    expect(claimAutoRepair('w1', 'v-fixed', T0 + 1_000)).toBe(false)
  })

  it('a NEW user build after an auto one re-arms eligibility', () => {
    markAiBuild('w1', 'v-fixed', { at: T0, auto: true })
    markAiBuild('w1', 'v-user', { at: T0 + 10_000 })
    expect(claimAutoRepair('w1', 'v-user', T0 + 11_000)).toBe(true)
  })

  it('tracks widgets independently', () => {
    markAiBuild('w1', 'v1', { at: T0 })
    markAiBuild('w2', 'v1', { at: T0 })
    expect(claimAutoRepair('w1', 'v1', T0 + 1_000)).toBe(true)
    expect(claimAutoRepair('w2', 'v1', T0 + 1_000)).toBe(true)
  })

  it('clearAutoRepair (widget removed) drops the entitlement', () => {
    markAiBuild('w1', 'v1', { at: T0 })
    clearAutoRepair('w1')
    expect(claimAutoRepair('w1', 'v1', T0 + 1_000)).toBe(false)
  })
})

describe('autoRepairPrompt', () => {
  it('names itself as the app, carries the error, and asks for probe-verified fixes', () => {
    const p = autoRepairPrompt('TypeError: cannot read properties of undefined')
    expect(p).toContain('Auto-fix')
    expect(p).toContain('TypeError: cannot read properties of undefined')
    expect(p).toContain('probe')
  })

  it('bounds a runaway error message', () => {
    const p = autoRepairPrompt('x'.repeat(10_000))
    expect(p.length).toBeLessThan(1_200)
  })
})

describe('theme auto-repair', () => {
  beforeEach(() => __resetAutoRepair())

  it('eligibility mirrors the claim without spending it', () => {
    markAiBuild('w1', 'v1', { at: T0 })
    expect(autoRepairEligible('w1', 'v1', T0 + 1_000)).toBe(true)
    expect(autoRepairEligible('w1', 'v1', T0 + 1_000)).toBe(true) // still unclaimed
    expect(claimAutoRepair('w1', 'v1', T0 + 1_000)).toBe(true)
    expect(autoRepairEligible('w1', 'v1', T0 + 2_000)).toBe(false) // one turn per version, shared with crashes
    expect(autoRepairEligible('w1', 'v1', T0 + AUTO_REPAIR_WINDOW_MS + 1)).toBe(false)
  })

  it('only a real off-theme render qualifies, not a muted caption or two', () => {
    expect(themeRepairFindings({ lowContrast: 2, offThemeBg: false }, true)).toEqual([])
    expect(themeRepairFindings({ lowContrast: 3 }, true)).toHaveLength(1)
    expect(themeRepairFindings({ offThemeBg: true }, false)[0]).toContain('light theme')
  })

  it('asks for a styling-only fix built on the theme variables', () => {
    const p = themeRepairPrompt(themeRepairFindings({ lowContrast: 5, offThemeBg: true }, true))
    expect(p).toMatch(/^Auto-fix:/)
    expect(p).toContain('5 text elements')
    expect(p).toContain('var(--nexow-text)')
    expect(p).toContain('Change styling only')
  })
})
