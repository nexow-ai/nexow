// @vitest-environment node
// Scoped per-card theming: --ui-* vars emitted on a wrapper so a community post
// renders in its author's profile theme without touching the global apply layer.
import { describe, it, expect } from 'vitest'
import { scopedThemeVars, scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { defaultAppearance, canonicalLook, PALETTE_HEX, type ThemeDef } from '~/composables/settings/useAppearance'

function theme(patch: Partial<ThemeDef> = {}): ThemeDef {
  return { ...defaultAppearance().themes.light, ...patch }
}

describe('scopedThemeVars', () => {
  it('maps named neutrals onto Tailwind palette vars per mode (Nuxt UI token map)', () => {
    const light = scopedThemeVars(theme({ neutral: 'slate' }), 'light')
    expect(light['--ui-bg-elevated']).toBe('var(--color-slate-100)')
    expect(light['--ui-border']).toBe('var(--color-slate-200)')
    expect(light['--ui-text']).toBe('var(--color-slate-700)')
    const dark = scopedThemeVars(theme({ neutral: 'slate' }), 'dark')
    expect(dark['--ui-bg']).toBe('var(--color-slate-900)')
    expect(dark['--ui-bg-elevated']).toBe('var(--color-slate-800)')
    expect(dark['--ui-text-highlighted']).toBe('#ffffff')
  })

  it('pins the light bg to white at the default neutral, derives it otherwise (apply-layer parity)', () => {
    expect(scopedThemeVars(theme(), 'light')['--ui-bg']).toBe('#ffffff')
    expect(scopedThemeVars(theme({ neutral: 'stone' }), 'light')['--ui-bg']).toBe('var(--color-stone-50)')
  })

  it('synthesises the tinted-gray ramp for a custom neutral', () => {
    const vars = scopedThemeVars(theme({ neutralCustom: '#336699' }), 'dark')
    expect(vars['--ui-bg']).toMatch(/^oklch\(/)
    expect(vars['--ui-border']).toMatch(/^oklch\(/)
  })

  it('resolves the accent: palette hex, custom hex, gradient first stop', () => {
    expect(scopedThemeVars(theme({ accent: { type: 'palette', name: 'rose' } }), 'light')['--ui-primary'])
      .toBe(PALETTE_HEX.rose)
    expect(scopedThemeVars(theme({ accent: { type: 'custom', hex: '#123456' } }), 'light')['--ui-primary'])
      .toBe('#123456')
    expect(scopedThemeVars(theme({ accent: { type: 'gradient', name: 'sunset' } }), 'light')['--ui-primary'])
      .toBe('#f97316')
  })

  it('lets explicit surfaces/text overrides win over the neutral derivation', () => {
    const vars = scopedThemeVars(theme({
      surfaces: { bg: '#111111', elevated: '#222222', border: '#333333' },
      text: { heading: '#aaaaaa', body: '#bbbbbb', muted: '#cccccc' }
    }), 'dark')
    expect(vars['--ui-bg']).toBe('#111111')
    expect(vars['--ui-bg-elevated']).toBe('#222222')
    expect(vars['--ui-border']).toBe('#333333')
    expect(vars['--ui-text-highlighted']).toBe('#aaaaaa')
    expect(vars['--ui-text']).toBe('#bbbbbb')
    expect(vars['--ui-text-toned']).toBe('#bbbbbb')
    expect(vars['--ui-text-muted']).toBe('#cccccc')
    expect(vars['--ui-text-dimmed']).toBe('#cccccc')
  })
})

describe('scopedThemeVarsFromSnapshot', () => {
  it('returns undefined for null / non-object snapshots (card renders untouched)', () => {
    expect(scopedThemeVarsFromSnapshot(null, 'light')).toBeUndefined()
    expect(scopedThemeVarsFromSnapshot(undefined, 'light')).toBeUndefined()
    expect(scopedThemeVarsFromSnapshot('gibberish', 'light')).toBeUndefined()
    expect(scopedThemeVarsFromSnapshot([1, 2], 'light')).toBeUndefined()
  })

  it('clamps hostile object snapshots through sanitizePrefs before emitting CSS', () => {
    const vars = scopedThemeVarsFromSnapshot({
      themes: { dark: { accent: { type: 'custom', hex: 'url(javascript:x)' }, surfaces: { bg: 42 } } }
    }, 'dark')
    // Bad accent hex → default dark palette accent; non-string surface dropped.
    expect(vars).toBeTruthy()
    expect(vars!['--ui-primary']).toBe(PALETTE_HEX.green)
    expect(vars!['--ui-bg']).toBe('var(--color-zinc-900)')
  })

  it('renders a real snapshot with the requested mode half', () => {
    const prefs = canonicalLook(defaultAppearance())
    prefs.themes.light.accent = { type: 'palette', name: 'violet' }
    prefs.themes.dark.accent = { type: 'palette', name: 'amber' }
    expect(scopedThemeVarsFromSnapshot(prefs, 'light')!['--ui-primary']).toBe(PALETTE_HEX.violet)
    expect(scopedThemeVarsFromSnapshot(prefs, 'dark')!['--ui-primary']).toBe(PALETTE_HEX.amber)
  })
})
