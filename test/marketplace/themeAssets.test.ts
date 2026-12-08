// A theme is the only asset whose whole value is visible at a glance, which makes
// the swatch load-bearing: it is what a PAID theme's card is allowed to show, so it
// has to identify the theme without being the theme.

import { describe, it, expect } from 'vitest'
import { parseThemeArtifact, themeAssetPayload, themeInstallPlan, themeSwatch } from '~/marketplace/themeAssets'
import { defaultAppearance } from '~/composables/settings/useAppearance'

function look() {
  const prefs = defaultAppearance()
  prefs.mode = 'dark'
  prefs.activePreset = 'terminal'
  prefs.themes.light.surfaces.bg = '#fdfdfd'
  prefs.themes.dark.surfaces.bg = '#0b0b0f'
  prefs.fonts.mono = 'ibm-plex-mono'
  prefs.density = 'compact'
  return prefs
}

describe('themeAssetPayload', () => {
  it('captures the look and a four-colour swatch', () => {
    const payload = themeAssetPayload({ name: 'Terminal', prefs: look() })!
    expect(payload.kind).toBe('theme')
    expect(payload.title).toBe('Terminal')
    expect(payload.swatch).toHaveLength(4)
    expect(payload.swatch[0]).toBe('#fdfdfd')
    expect(payload.swatch[2]).toBe('#0b0b0f')
    expect(payload.prefs?.fonts.mono).toBe('ibm-plex-mono')
    expect(payload.prefs?.density).toBe('compact')
  })

  it('shares a LOOK, not the author’s current mode or preset', () => {
    const payload = themeAssetPayload({ name: 'Terminal', prefs: look() })!
    expect(payload.prefs?.mode).toBe('system')
    expect(payload.prefs?.activePreset).toBeNull()
  })

  it('refuses a theme with no look at all', () => {
    expect(themeAssetPayload({ name: 'Broken', prefs: null as never })).toBeNull()
  })
})

describe('parseThemeArtifact', () => {
  it('reads back a published payload', () => {
    const payload = themeAssetPayload({ name: 'Terminal', prefs: look() })!
    const parsed = parseThemeArtifact(JSON.parse(JSON.stringify(payload)))!
    expect(parsed.title).toBe('Terminal')
    expect(parsed.swatch).toEqual(payload.swatch)
    expect(parsed.prefs).toBeTruthy()
  })

  it('keeps a LOCKED preview usable — a swatch, and deliberately no look', () => {
    const locked = parseThemeArtifact({ kind: 'theme', locked: true, title: 'Terminal', swatch: ['#fff', '#f00', '#000', '#0f0'] })!
    expect(locked.swatch).toHaveLength(4)
    expect(locked.prefs).toBeUndefined()
    // Which is exactly why it cannot be installed.
    expect(themeInstallPlan(locked)).toBeNull()
  })

  it('derives a swatch for a backfilled payload that never had one', () => {
    const parsed = parseThemeArtifact({ kind: 'theme', title: 'Old', prefs: look() })!
    expect(parsed.swatch).toHaveLength(4)
    expect(parsed.swatch[0]).toBe('#fdfdfd')
  })

  it('rejects anything that is not a theme payload', () => {
    expect(parseThemeArtifact(null)).toBeNull()
    expect(parseThemeArtifact({ kind: 'widget' })).toBeNull()
  })
})

describe('themeInstallPlan', () => {
  it('canonicalizes the untrusted look on the way in', () => {
    const payload = themeAssetPayload({ name: 'Terminal', prefs: look() })!
    // A payload off the wire could name a mode; installing must not adopt it.
    payload.prefs!.mode = 'dark'
    const plan = themeInstallPlan(payload)!
    expect(plan.name).toBe('Terminal')
    expect(plan.prefs.mode).toBe('system')
  })

  it('falls back to a name rather than installing something unnamed', () => {
    const payload = themeAssetPayload({ name: '', prefs: look() })!
    expect(themeInstallPlan(payload, 'From the marketplace')!.name).toBe('From the marketplace')
    expect(themeInstallPlan(payload)!.name).toBe('Installed theme')
  })
})

describe('themeSwatch', () => {
  it('falls back to sane colours when a look is missing its surfaces', () => {
    const swatch = themeSwatch(defaultAppearance())
    expect(swatch).toHaveLength(4)
    expect(swatch[0]).toBe('#ffffff')
    expect(swatch[2]).toBe('#0a0a0a')
  })
})

describe('brand logo', () => {
  it('never leaves with a published theme, nor arrives with an installed one', () => {
    const prefs = look()
    prefs.brandLogo = 'https://cdn.example.com/acme.svg'
    expect(themeAssetPayload({ name: 'Acme', prefs })!.prefs!.brandLogo).toBeNull()
    // A payload crafted with one (it is untrusted input) installs without it.
    expect(themeInstallPlan({ kind: 'theme', title: 'Acme', swatch: [], prefs })!.prefs.brandLogo).toBeNull()
  })
})
