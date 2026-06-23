// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { buildAppearanceCss, mergePrefs, defaultAppearance } from '~/composables/useAppearance'
import { applyPreset, importAppearance, exportAppearance, PRESETS } from '~/utils/appearancePresets'

describe('buildAppearanceCss', () => {
  it('emits NOTHING at the default — named palettes go through appConfig, not CSS', () => {
    // The previous look must be byte-for-byte unchanged: no injected overrides.
    expect(buildAppearanceCss(defaultAppearance(), 'light')).toBe('')
    expect(buildAppearanceCss(defaultAppearance(), 'dark')).toBe('')
  })

  it('never references Tailwind --color-* vars (the regression that whited-out the app)', () => {
    const p = defaultAppearance()
    p.themes.light.surfaces.bg = '#fff'
    p.themes.dark.accent = { type: 'custom', hex: '#268bd2' }
    expect(buildAppearanceCss(p, 'light')).not.toContain('var(--color-')
    expect(buildAppearanceCss(p, 'dark')).not.toContain('var(--color-')
  })

  it('synthesises an oklch ramp for a custom-hex accent in the active mode', () => {
    const p = defaultAppearance()
    p.themes.dark.accent = { type: 'custom', hex: '#268bd2' }
    const css = buildAppearanceCss(p, 'dark')
    expect(css).toContain('html.dark{')
    expect(css).toContain('--ui-color-primary-500:oklch(')
    // ...but only when that theme is the active one.
    expect(buildAppearanceCss(p, 'light')).toBe('')
  })

  it('writes only the surface overrides that are set, in a high-specificity block', () => {
    const p = defaultAppearance()
    p.themes.light.surfaces.bg = '#fdf6e3'
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('html:root{')
    expect(css).toContain('--ui-bg:#fdf6e3;')
    expect(css).not.toContain('--ui-bg-elevated:')
  })

  it('emits global tokens only when they differ from the default', () => {
    const p = defaultAppearance()
    p.radius = 'xl'
    p.fonts.mono = 'jetbrains-mono'
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--ui-radius:0.5rem;')
    expect(css).toContain('--font-mono:')
    expect(css).not.toContain('--font-sans:') // still default
  })

  it('rounds widgets independently of the app via --nexow-widget-radius', () => {
    const p = defaultAppearance()
    p.widgetRadius = 'none'
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--nexow-widget-radius:0rem;')
    expect(css).not.toContain('--ui-radius:') // app radius untouched
  })
})

describe('mergePrefs', () => {
  it('deep-merges a partial patch without dropping siblings', () => {
    const merged = mergePrefs(defaultAppearance(), { radius: 'xl', themes: { dark: { neutral: 'slate' } } })
    expect(merged.radius).toBe('xl')
    expect(merged.themes.dark.neutral).toBe('slate')
    // Untouched siblings survive.
    expect(merged.themes.light.neutral).toBe('zinc')
    expect(merged.density).toBe('comfortable')
  })
})

describe('presets', () => {
  it('every preset applies and stamps activePreset', () => {
    for (const preset of PRESETS) {
      const next = applyPreset(defaultAppearance(), preset.id)
      expect(next.activePreset).toBe(preset.id)
    }
  })

  it('round-trips through export/import', () => {
    const p = applyPreset(defaultAppearance(), 'solarized')
    const back = importAppearance(exportAppearance(p))
    expect(back).not.toBeNull()
    expect(back!.themes.light.accent).toEqual(p.themes.light.accent)
    // Import is treated as a manual edit → no longer a named preset.
    expect(back!.activePreset).toBeNull()
  })

  it('returns null for invalid JSON', () => {
    expect(importAppearance('{not json')).toBeNull()
  })
})
