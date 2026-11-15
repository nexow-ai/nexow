// themeCardScene is what keeps a card honest: it paints ONE theme, in full,
// whatever the app around it is wearing. These pin the parts that would quietly
// leak the app's look into a card (unset canvas vars) or misrepresent the theme
// (gradient / RGB accents, surface styles, lit panels).
import { describe, it, expect } from 'vitest'
import { themeCardScene, staticThemeCardScene, inkOn } from '~/themes/themeCard'
import { defaultAppearance, SANS_FONTS } from '~/composables/settings/useAppearance'
import { applyPreset } from '~/utils/appearance/appearancePresets'

describe('themeCardScene', () => {
  it('scopes the theme half it is asked for', () => {
    const p = defaultAppearance()
    p.themes.light.accent = { type: 'custom', hex: '#11aa55' }
    p.themes.dark.accent = { type: 'custom', hex: '#22bb66' }
    expect(themeCardScene(p, 'light').vars['--ui-primary']).toBe('#11aa55')
    expect(themeCardScene(p, 'dark').vars['--ui-primary']).toBe('#22bb66')
  })

  it('always writes the canvas vars, so the app\'s own --nexow-canvas-* never leak in', () => {
    const vars = themeCardScene(defaultAppearance(), 'dark').vars
    for (const k of ['--nexow-canvas-bg', '--nexow-canvas-grid', '--nexow-canvas-cell', '--nexow-vignette']) {
      expect([k, typeof vars[k] === 'string' && vars[k]!.length > 0]).toEqual([k, true])
    }
    const midnight = themeCardScene(applyPreset('midnight'), 'dark').vars
    expect(midnight['--nexow-canvas-bg']).toBe('#080c1a')
    expect(midnight['--nexow-canvas-grid']).toBe('#1f2745')
  })

  it('carries the pattern, the vignette and the theme font', () => {
    const scene = themeCardScene(applyPreset('mainframe'), 'dark')
    expect(scene.pattern).toBe('circuit')
    expect(scene.vignette).toBe(true)
    expect(scene.font).toBe(SANS_FONTS.geist!.stack)
  })

  it('paints aurora only when the theme has it', () => {
    expect(themeCardScene(defaultAppearance(), 'dark').aurora).toBeNull()
    expect(themeCardScene(applyPreset('aurora'), 'dark').aurora).toContain('radial-gradient')
  })

  it('shows gradient accents as gradients and RGB mode as the spectrum', () => {
    expect(themeCardScene(applyPreset('aurora'), 'dark').accentFill).toContain('linear-gradient')
    const prism = themeCardScene(applyPreset('prism'), 'dark').accentFill
    expect(prism).toContain('#ff3b3b')
    expect(prism).toContain('#3bd7ff')
  })

  it('follows the widget surface style and lights the panel edge', () => {
    const mainframe = themeCardScene(applyPreset('mainframe'), 'dark')
    expect(mainframe.widget.surface).toBe('outline')
    expect(mainframe.widget.background).toBe('transparent')
    expect(mainframe.panel.beam).toBe(true)
    expect(mainframe.panel.border).toBe(mainframe.accentHex)
    const plain = themeCardScene(defaultAppearance(), 'dark')
    expect(plain.panel.beam).toBe(false)
    expect(plain.panel.glow).toBe(false)
  })
})

describe('staticThemeCardScene', () => {
  it('derives a static look once per mode and hands back the same scene', () => {
    const p = applyPreset('abyss')
    const dark = staticThemeCardScene(p, 'dark')
    expect(staticThemeCardScene(p, 'dark')).toBe(dark)
    expect(staticThemeCardScene(p, 'light')).not.toBe(dark)
    expect(dark).toEqual(themeCardScene(p, 'dark'))
  })
})

describe('inkOn', () => {
  it('picks dark ink on light accents and white on dark ones', () => {
    expect(inkOn('#ffd400')).toBe('#0a0a0a')
    expect(inkOn('#1e40af')).toBe('#ffffff')
  })
})
