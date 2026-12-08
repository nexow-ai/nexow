// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { reactive } from 'vue'
import { buildAppearanceCss, mergePrefs, defaultAppearance, sanitizePrefs, sameLook, canonicalLook, requiredTier, resolveSplashLoaderColors, resolveBootSplashColors, PALETTE_HEX, type AppearancePrefs } from '~/composables/settings/useAppearance'
import { hexToChromaHue } from '~/utils/appearance/colorRamp'
import { applyPreset, importAppearance, exportAppearance, PRESETS, presetLooks } from '~/utils/appearance/appearancePresets'
import { PRESET_COLLECTIONS } from '~/themes/presets/collections'

describe('sameLook', () => {
  it('ignores mode and activePreset — a theme is a look, not a mode or selection', () => {
    const a = defaultAppearance()
    const b = defaultAppearance()
    b.mode = 'dark'
    b.activePreset = 'user:whatever'
    expect(sameLook(a, b)).toBe(true)
  })

  it('detects a divergent look (accent changed)', () => {
    const a = defaultAppearance()
    const b = defaultAppearance()
    b.themes.light.accent = { type: 'palette', name: 'red' }
    expect(sameLook(a, b)).toBe(false)
  })
})

describe('theme domains (canvas / panels / modal / toast / profile)', () => {
  it('defaults every domain group to all-null overrides', () => {
    const t = defaultAppearance().themes.light
    expect(t.canvas).toEqual({ bg: null, grid: null })
    expect(t.panels).toEqual({ bg: null, border: null, header: null })
    expect(t.modal).toEqual({ bg: null, border: null, overlay: null })
    expect(t.toast).toEqual({ bg: null, border: null, text: null })
    expect(t.profile).toEqual({ bg: null, cardBg: null, cardBorder: null, heading: null, accent: null })
  })

  it('sanitizes legacy prefs (no domain groups) into well-formed ones — additive schema', () => {
    const legacy: Record<string, unknown> = JSON.parse(JSON.stringify(defaultAppearance()))
    const themes = legacy.themes as Record<string, Record<string, unknown>>
    for (const k of ['light', 'dark']) {
      delete themes[k]!.canvas
      delete themes[k]!.panels
      delete themes[k]!.modal
      delete themes[k]!.toast
      delete themes[k]!.profile
    }
    const next = sanitizePrefs(legacy)
    expect(next.themes.light.canvas).toEqual({ bg: null, grid: null })
    expect(next.themes.dark.profile).toEqual({ bg: null, cardBg: null, cardBorder: null, heading: null, accent: null })
    expect(sameLook(next, defaultAppearance())).toBe(true)
  })

  it('emits domain vars and rules only when set', () => {
    const p = defaultAppearance()
    const css = buildAppearanceCss(p, 'light')
    expect(css).not.toContain('--nexow-canvas')
    expect(css).not.toContain('.chrome-panel-stack')
    expect(css).not.toContain('.nexow-modal-overlay')
    expect(css).not.toContain('.nexow-toast-root')

    p.themes.light.canvas = { bg: '#101010', grid: '#333333' }
    p.themes.light.modal = { bg: '#202020', border: '#303030', overlay: '#00000080' }
    p.themes.light.toast = { bg: '#111111', border: null, text: '#eeeeee' }
    p.themes.light.panels = { bg: '#181818', border: '#282828', header: '#222222' }
    const themed = buildAppearanceCss(p, 'light')
    expect(themed).toContain('--nexow-canvas-bg:#101010;')
    expect(themed).toContain('--nexow-canvas-grid:#333333;')
    expect(themed).toContain('--nexow-modal-bg:#202020;')
    expect(themed).toContain('--nexow-toast-bg:#111111;')
    expect(themed).not.toContain('--nexow-toast-border')
    expect(themed).toContain('html:root .chrome-panel-stack>aside{--ui-bg:#181818;--ui-border:#282828;}')
    expect(themed).toContain('.chrome-panel-header')
    expect(themed).toContain('html:root .nexow-modal-overlay{background-color:#00000080;}')
    expect(themed).toContain('html:root .nexow-toast-root{--ui-text-highlighted:#eeeeee;')
  })

  it('renders only the ACTIVE mode’s domain overrides', () => {
    const p = defaultAppearance()
    p.themes.dark.panels = { bg: '#181818', border: null, header: null }
    expect(buildAppearanceCss(p, 'light')).not.toContain('.chrome-panel-stack')
    expect(buildAppearanceCss(p, 'dark')).toContain('.chrome-panel-stack')
  })
})

describe('canonicalLook', () => {
  it('strips the non-look fields: mode → system, activePreset → null', () => {
    const p = defaultAppearance()
    p.mode = 'dark'
    p.activePreset = 'user:x'
    const canon = canonicalLook(p)
    expect(canon.mode).toBe('system')
    expect(canon.activePreset).toBeNull()
    expect(sameLook(canon, p)).toBe(true)
  })

  it('clamps hostile input exactly like sanitizePrefs (persistence-side twin of sameLook)', () => {
    const canon = canonicalLook({ radius: 'gigantic', themes: { light: { accent: { type: 'custom', hex: 'nope' } } } })
    expect(canon.radius).toBe('md')
    expect(canon.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
  })

  it('is idempotent', () => {
    const once = canonicalLook(defaultAppearance())
    expect(canonicalLook(once)).toEqual(once)
  })
})

describe('defaultAppearance', () => {
  it('uses teal in light mode and green in dark mode as default accents', () => {
    const d = defaultAppearance()
    expect(d.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
    expect(d.themes.dark.accent).toEqual({ type: 'palette', name: 'green' })
  })

  it('defaults the minimum widget width to a readable, reflow-on value', () => {
    expect(defaultAppearance().minWidgetWidth).toBe('md')
  })

  it('defaults the boot splash loader to the circular style', () => {
    expect(defaultAppearance().splashLoader).toBe('rounded')
  })

  it('defaults the header logo to the icon mark', () => {
    expect(defaultAppearance().logo).toBe('short')
  })
})

describe('minWidgetWidth sanitize', () => {
  it('falls back to the default for an unknown value', () => {
    expect(sanitizePrefs({ minWidgetWidth: 'nonsense' }).minWidgetWidth).toBe('md')
  })
  it('keeps a recognised value (including the "off" sentinel)', () => {
    expect(sanitizePrefs({ minWidgetWidth: 'off' }).minWidgetWidth).toBe('off')
    expect(sanitizePrefs({ minWidgetWidth: 'lg' }).minWidgetWidth).toBe('lg')
  })
})

describe('logo sanitize', () => {
  it('falls back to the default for an unknown value', () => {
    expect(sanitizePrefs({ logo: 'wordmark' }).logo).toBe('short')
  })
  it('keeps recognised values including full', () => {
    expect(sanitizePrefs({ logo: 'full' }).logo).toBe('full')
    expect(sanitizePrefs({ logo: 'none' }).logo).toBe('none')
  })
})

describe('chrome layout sanitize', () => {
  it('defaults the header to the top on desktop, the bottom on phones, the rail to the left', () => {
    const d = defaultAppearance()
    expect(d.headerPosition).toEqual({ desktop: 'top', mobile: 'bottom' })
    expect(d.headerDirection).toEqual({ desktop: 'ltr', mobile: 'ltr' })
    expect(d.railSide).toBe('left')
    expect(d.headerTabs).toBe('screens')
  })
  it('keeps recognised values per device and clamps the rest field by field', () => {
    const p = sanitizePrefs({
      headerPosition: { desktop: 'bottom', mobile: 'sideways' },
      headerDirection: { desktop: 'rtl', mobile: 'toString' },
      railSide: 'right',
      headerTabs: 'workspaces'
    })
    expect(p.headerPosition).toEqual({ desktop: 'bottom', mobile: 'bottom' })
    expect(p.headerTabs).toBe('workspaces')
    expect(sanitizePrefs({ headerTabs: 'both' }).headerTabs).toBe('screens')
    expect(p.headerDirection).toEqual({ desktop: 'rtl', mobile: 'ltr' })
    expect(p.railSide).toBe('right')
    expect(sanitizePrefs({ headerPosition: 'bottom', railSide: 'up' }).headerPosition).toEqual({ desktop: 'top', mobile: 'bottom' })
  })
  it('travels with a theme: canonicalLook keeps it, and it emits no CSS', () => {
    const p = { ...defaultAppearance(), headerPosition: { desktop: 'bottom', mobile: 'top' }, railSide: 'right', headerTabs: 'workspaces' } as AppearancePrefs
    expect(canonicalLook(p).headerPosition).toEqual({ desktop: 'bottom', mobile: 'top' })
    expect(canonicalLook(p).railSide).toBe('right')
    expect(canonicalLook(p).headerTabs).toBe('workspaces')
    expect(buildAppearanceCss(p, 'light')).toBe(buildAppearanceCss(defaultAppearance(), 'light'))
  })
})

describe('splashLoader sanitize', () => {
  it('falls back to the default for an unknown value', () => {
    expect(sanitizePrefs({ splashLoader: 'spinner' }).splashLoader).toBe('rounded')
  })
  it('keeps a recognised value', () => {
    expect(sanitizePrefs({ splashLoader: 'horizontal' }).splashLoader).toBe('horizontal')
  })
  it('sanitizes splash loader colors per mode', () => {
    const p = sanitizePrefs({
      splashLoaderColors: {
        light: { fill: '#112233', bg: 42, extra: '#fff' },
        dark: { fill: 'not-a-hex', bg: '#0a0a0a' }
      }
    })
    expect(p.splashLoaderColors.light).toEqual({ fill: '#112233', bg: null })
    expect(p.splashLoaderColors.dark).toEqual({ fill: null, bg: '#0a0a0a' })
  })
})

describe('resolveBootSplashColors', () => {
  it('uses neutral defaults on first visit (no saved prefs)', () => {
    expect(resolveBootSplashColors(null, 'light')).toEqual({
      fill: '#000000',
      bg: '#ffffff'
    })
    expect(resolveBootSplashColors(null, 'dark')).toEqual({
      fill: '#ffffff',
      bg: '#18181b'
    })
  })

  it('uses the theme accent for returning users when loader fill is unset', () => {
    const prefs = defaultAppearance()
    expect(resolveBootSplashColors(prefs, 'light')).toEqual({
      fill: '#14b8a6',
      bg: '#ffffff'
    })
    expect(resolveBootSplashColors(prefs, 'dark')).toEqual({
      fill: '#22c55e',
      bg: '#18181b'
    })
  })

  it('uses the first gradient stop for boot splash when a gradient accent is set', () => {
    const prefs = defaultAppearance()
    prefs.themes.light.accent = { type: 'gradient', name: 'aurora' }
    expect(resolveBootSplashColors(prefs, 'light')).toEqual({
      fill: '#22d3ee',
      bg: '#ffffff'
    })
  })

  it('prefers explicit splash loader overrides over accent', () => {
    const prefs = defaultAppearance()
    prefs.splashLoaderColors.light.fill = '#ff00aa'
    expect(resolveBootSplashColors(prefs, 'light')).toEqual({
      fill: '#ff00aa',
      bg: '#ffffff'
    })
  })
})

describe('resolveSplashLoaderColors', () => {
  it('uses built-in defaults when overrides are null', () => {
    expect(resolveSplashLoaderColors(defaultAppearance().splashLoaderColors, 'light')).toEqual({
      fill: '#000000',
      bg: '#ffffff'
    })
    expect(resolveSplashLoaderColors(defaultAppearance().splashLoaderColors, 'dark')).toEqual({
      fill: '#ffffff',
      bg: '#18181b'
    })
  })

  it('applies saved overrides for the active mode', () => {
    const colors = defaultAppearance().splashLoaderColors
    colors.light.fill = '#ff00aa'
    colors.dark.bg = '#001122'
    expect(resolveSplashLoaderColors(colors, 'light')).toEqual({
      fill: '#ff00aa',
      bg: '#ffffff'
    })
    expect(resolveSplashLoaderColors(colors, 'dark')).toEqual({
      fill: '#ffffff',
      bg: '#001122'
    })
  })
})

// The structural knobs added alongside the tier gates. All of them share one
// contract with the rest of the apply layer: a pref sitting on its SHIPPED value
// emits nothing at all, and main.css's var() fallback IS that shipped value — so
// an untouched theme produces byte-identical CSS (asserted right below).
describe('buildAppearanceCss — structural knobs', () => {
  it('emits each token only once its pref leaves the shipped default', () => {
    const cases: [Partial<AppearancePrefs>, string][] = [
      [{ letterSpacing: 'wide' }, 'letter-spacing:0.018em;'],
      [{ elevation: 'dramatic' }, '--nexow-elevation:1.75;'],
      [{ glass: 'heavy' }, '--nexow-glass-blur:84px;--nexow-glass-tint:40%;'],
      [{ canvasVignette: 'medium' }, '--nexow-vignette:0.36;']
    ]
    for (const [patch, token] of cases) {
      expect(buildAppearanceCss({ ...defaultAppearance(), ...patch }, 'light')).toContain(token)
    }
    // …and the shipped values emit nothing (covered globally by the "" case too).
    const shipped = { ...defaultAppearance(), letterSpacing: 'normal', elevation: 'raised', glass: 'medium', canvasVignette: 'off' } as AppearancePrefs
    expect(buildAppearanceCss(shipped, 'light')).toBe('')
  })

  it('turns aurora motion into ready-made percentages and durations', () => {
    const p = { ...defaultAppearance(), auroraMotion: 'storm' as const }
    const css = buildAppearanceCss(p, 'light')
    // strength 2 × the base 42%/34% tints, clamped at 92%.
    expect(css).toContain('--nexow-aurora-a:84%;--nexow-aurora-b:68%;')
    // pace 0.4 × the base 44s/58s drift.
    expect(css).toContain('--nexow-aurora-pace-a:18s;--nexow-aurora-pace-b:23s;')
    expect(css).toContain('--nexow-aurora-blur:48px;')
    // The CSS never has to do arithmetic on a bare multiplier.
    expect(css).not.toContain('calc(')
  })

  it('clamps an aurora tint that would otherwise exceed 100%', () => {
    for (const motion of ['calm', 'balanced', 'vivid', 'storm'] as const) {
      const css = buildAppearanceCss({ ...defaultAppearance(), auroraMotion: motion }, 'light')
      for (const [, pct] of css.matchAll(/--nexow-aurora-[ab]:(\d+)%/g)) {
        expect(Number(pct)).toBeLessThanOrEqual(92)
      }
    }
  })

  it('scopes the widget shell and the panel stack with their own selectors', () => {
    const glass = buildAppearanceCss({ ...defaultAppearance(), widgetSurface: 'glass' }, 'light')
    expect(glass).toContain('html:root .widget-shell{')
    expect(glass).toContain('backdrop-filter:blur(18px)')

    const hover = buildAppearanceCss({ ...defaultAppearance(), widgetHover: 'glow' }, 'light')
    expect(hover).toContain('html:root .widget-shell:hover{')

    const panels = buildAppearanceCss({ ...defaultAppearance(), panelGlass: 'heavy', panelGlow: true }, 'light')
    expect(panels).toContain('html:root .chrome-panel-stack>aside{')
    expect(panels).toContain('blur(48px)')
    expect(panels).toContain('--ui-primary')

    // `default` / `off` are the component's own classes — no rule at all.
    expect(buildAppearanceCss(defaultAppearance(), 'light')).not.toContain('.widget-shell')
  })

  it('stills every skeleton only when Loader → skeletons is Static', () => {
    const still = buildAppearanceCss({ ...defaultAppearance(), skeletonMotion: 'static' }, 'light')
    expect(still).toContain('html:root .nexow-skeleton,html:root .nexow-skeleton::before,html:root .nexow-skeleton::after{animation:none!important;}')

    // Animated (default) leaves the components' own pulse alone; junk falls back to it.
    expect(buildAppearanceCss(defaultAppearance(), 'light')).not.toContain('.nexow-skeleton')
    expect(sanitizePrefs({ skeletonMotion: 'wobble' }).skeletonMotion).toBe('animated')
  })

  it('strokes the panel edge in the accent only when the toggle is on', () => {
    const on = buildAppearanceCss({ ...defaultAppearance(), panelAccentBorder: true }, 'light')
    expect(on).toContain('html:root .chrome-panel-stack>aside{border-left-color:var(--ui-primary);}')

    // Off by default: the panels keep their own `border-default`.
    expect(buildAppearanceCss(defaultAppearance(), 'light')).not.toContain('border-left-color')
  })

  it('lights the panel edge and animates a beam down it only when the toggle is on', () => {
    const on = buildAppearanceCss({ ...defaultAppearance(), panelEdgeBeam: true }, 'light')
    // Only the OPEN panels (the ones carrying `border-l`) get a lit edge.
    expect(on).toContain('html:root .chrome-panel-stack>aside.border-l{border-left-color:var(--ui-primary);}')
    expect(on).toContain('html:root .chrome-panel-stack>aside.border-l::before{')
    expect(on).toContain('animation:nexow-panel-beam')
    // The comet's travel is the only animated layer; the halo restates 0 0.
    expect(on).toContain('background-position:0 var(--nexow-panel-beam-from),0 0;')
    // Motion is the whole point, so it has to be opt-out-able.
    expect(on).toContain('@media (prefers-reduced-motion:reduce)')

    expect(buildAppearanceCss(defaultAppearance(), 'light')).not.toContain('nexow-panel-beam')
  })

  it('sweeps the accent hue when RGB mode is on, and stays quiet when off', () => {
    const on = buildAppearanceCss({ ...defaultAppearance(), rgbMode: true }, 'light')
    expect(on).toContain('--ui-color-primary-500:oklch(')
    expect(on).toContain('var(--nexow-rgb-hue)')
    expect(on).toContain('@property --nexow-rgb-hue')
    expect(on).toContain('@keyframes nexow-rgb-hue')
    expect(on).toContain('html.nexow-rgb-accent{animation:nexow-rgb-hue 36s linear infinite;}')
    // Starts on the live accent (teal in light) so the switch does not jump to red.
    const start = Math.round(hexToChromaHue(PALETTE_HEX.teal).h * 100) / 100
    expect(on).toContain(`initial-value:${start}`)
    expect(on).toContain(`--nexow-rgb-hue:${start + 360}`)
    expect(on).toContain('--nexow-accent-gradient:linear-gradient(135deg,')
    expect(on).toContain('html.nexow-gradient-accent')
    expect(on).toContain('@media (prefers-reduced-motion:reduce)')
    expect(buildAppearanceCss(defaultAppearance(), 'light')).not.toContain('nexow-rgb-hue')
  })

  it('paints a hand-built gradient exactly like a named one', () => {
    const p = defaultAppearance()
    p.themes.light.accent = { type: 'customGradient', from: '#22d3ee', to: '#b072ff', mid: null, angle: 90 }
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--nexow-accent-gradient:linear-gradient(90deg')
    expect(css).toContain('--nexow-accent-from:#22d3ee;')
    expect(css).toContain('--nexow-accent-secondary:#b072ff;')
    // The gradient-accent rule block rides along, same as for a named gradient.
    expect(css).toContain('html.nexow-gradient-accent')
  })
})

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

  it('derives the light page background from a non-default neutral (so Neutral applies in light)', () => {
    const p = defaultAppearance()
    p.themes.light.neutral = 'stone'
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--ui-bg:var(--ui-color-neutral-50);')
    // Default neutral stays pure white (no derived bg), and an explicit bg wins.
    expect(buildAppearanceCss(defaultAppearance(), 'light')).toBe('')
    p.themes.light.surfaces.bg = '#fdf6e3'
    expect(buildAppearanceCss(p, 'light')).not.toContain('var(--ui-color-neutral-50)')
  })

  it('injects a desaturated neutral ramp + derives the light bg for a custom gray', () => {
    const p = defaultAppearance()
    p.themes.light.neutralCustom = '#268bd2'
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--ui-color-neutral-500:oklch(')
    expect(css).toContain('--ui-bg:var(--ui-color-neutral-50);')
    // No custom gray on the dark theme → that mode emits nothing.
    expect(buildAppearanceCss(p, 'dark')).toBe('')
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

  it('synthesises a blended ramp + gradient CSS vars for a gradient accent', () => {
    const p = defaultAppearance()
    p.themes.light.accent = { type: 'gradient', name: 'aurora' }
    const css = buildAppearanceCss(p, 'light')
    expect(css).toContain('--ui-color-primary-500:oklch(')
    expect(css).toContain('--nexow-accent-gradient:linear-gradient(135deg, #22d3ee 0%, #5b8cff 38%, #b072ff 100%);')
    expect(css).toContain('--nexow-accent-from:#22d3ee;')
    expect(css).toContain('--nexow-accent-secondary:#b072ff;')
    expect(css).toContain('html.nexow-gradient-accent .text-inverted.bg-primary')
    expect(css).toContain('[class^="border-primary"]')
    expect(css).not.toContain('[class*=border-primary]')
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
    expect(css).toContain('--ui-radius:0.625rem;')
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

  it('reads cleanly through a Vue reactive proxy (structuredClone would throw)', () => {
    // mergePrefs clones through JSON precisely because reactive proxies make
    // structuredClone throw DataCloneError — keep that regression covered.
    const live = reactive(defaultAppearance())
    const merged = mergePrefs(live, { radius: 'xl' })
    expect(merged.radius).toBe('xl')
    expect(merged.themes.light.neutral).toBe('zinc')
  })

  it('swaps the tagged-union accent wholesale instead of deep-merging it', () => {
    // palette -> custom must not keep the old `name` alongside the new `hex`.
    const toCustom = mergePrefs(defaultAppearance(), {
      themes: { light: { accent: { type: 'custom', hex: '#268bd2' } } }
    })
    expect(toCustom.themes.light.accent).toEqual({ type: 'custom', hex: '#268bd2' })
    // ...and the reverse (custom -> palette) must not keep a stale `hex`.
    const back = mergePrefs(toCustom, {
      themes: { light: { accent: { type: 'palette', name: 'green' } } }
    })
    expect(back.themes.light.accent).toEqual({ type: 'palette', name: 'green' })
  })
})

/** WCAG relative luminance of a `#rrggbb`. */
function luminance(hex: string): number {
  const s = hex.replace('#', '')
  const ch = [0, 2, 4].map((i) => {
    const v = parseInt(s.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}
function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

describe('presets', () => {
  it('every preset applies and stamps activePreset', () => {
    for (const preset of PRESETS) {
      const next = applyPreset(preset.id)
      expect(next.activePreset).toBe(preset.id)
    }
  })

  it('resolves over the DEFAULTS — deterministic, whatever was applied before', () => {
    // The old behavior merged the patch onto the LIVE prefs, so customizations a
    // preset didn't mention (domain colors, logo, …) bled into the applied look
    // and the result didn't match the preview swatch.
    const next = applyPreset('terminal')
    expect(next.themes.light.accent).toEqual({ type: 'palette', name: 'green' })
    expect(next.radius).toBe('none')
    expect(next.themes.light.canvas).toEqual({ bg: null, grid: null })
    expect(next.logo).toBe('short')
    expect(applyPreset('terminal')).toEqual(next)
  })

  it('the flagship Nexow preset IS the default look', () => {
    expect(sameLook(applyPreset('nexow'), defaultAppearance())).toBe(true)
  })

  it('every template outside the premium shelf renders in full on the FREE tier', () => {
    // The templates are the first thing a new account sees. One that quietly
    // folds back (a gradient accent flattened, an aurora dropped) previews a
    // look the account can't have, so every free shelf stays inside the free
    // feature envelope — see the header note in appearancePresets.ts.
    for (const preset of PRESETS.filter(p => p.collection !== 'premium')) {
      expect([preset.id, requiredTier(applyPreset(preset.id))]).toEqual([preset.id, 'free'])
    }
  })

  it('every premium template reaches above free — otherwise it belongs on a free shelf', () => {
    const premium = PRESETS.filter(p => p.collection === 'premium')
    expect(premium.length).toBeGreaterThanOrEqual(6)
    for (const preset of premium) {
      expect([preset.id, requiredTier(applyPreset(preset.id)) !== 'free']).toEqual([preset.id, true])
    }
    // Both paid tiers are showcased, not just one.
    const tiers = new Set(premium.map(p => requiredTier(applyPreset(p.id))))
    expect(tiers).toEqual(new Set(['supporter', 'sponsor']))
  })

  it('ships a wide set of templates with unique ids and labels on known shelves', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(34)
    expect(new Set(PRESETS.map(p => p.id)).size).toBe(PRESETS.length)
    expect(new Set(PRESETS.map(p => p.label)).size).toBe(PRESETS.length)
    for (const preset of PRESETS) {
      expect([preset.id, (PRESET_COLLECTIONS as readonly string[]).includes(preset.collection)]).toEqual([preset.id, true])
    }
    // Every shelf has something on it.
    for (const c of PRESET_COLLECTIONS) {
      expect([c, PRESETS.some(p => p.collection === c)]).toEqual([c, true])
    }
  })

  it('leads the gallery with the flagship', () => {
    expect(PRESETS[0]!.id).toBe('nexow')
  })

  it('presetLooks() resolves every template once, matching applyPreset + requiredTier', () => {
    const looks = presetLooks()
    expect(looks.map(l => l.id)).toEqual(PRESETS.map(p => p.id))
    expect(presetLooks()).toBe(looks)
    for (const look of looks) {
      expect(look.prefs).toEqual(applyPreset(look.id))
      expect(look.tier).toBe(requiredTier(look.prefs))
    }
  })

  it('keeps every template legible in both modes', () => {
    // Each template hand-paints its surfaces and its three text rungs, so a
    // slipped digit shows up as unreadable chrome rather than a type error.
    // Body and headings must clear WCAG AA (4.5:1); muted text is secondary, so
    // it only has to clear the large-text bar (3:1).
    for (const preset of PRESETS) {
      const prefs = applyPreset(preset.id)
      for (const mode of ['light', 'dark'] as const) {
        const t = prefs.themes[mode]
        if (!t.surfaces.bg) continue
        for (const [rung, min] of [['heading', 4.5], ['body', 4.5], ['muted', 3]] as const) {
          const fg = t.text[rung]
          if (!fg) continue
          const ratio = contrastRatio(fg, t.surfaces.bg)
          expect([preset.id, mode, rung, ratio >= min]).toEqual([preset.id, mode, rung, true])
        }
      }
    }
  })

  it('gives each template a distinct look', () => {
    // A template that resolves to the same pixels as another is a duplicate row
    // in the picker, not a choice.
    const looks = PRESETS.map(p => JSON.stringify(canonicalLook(applyPreset(p.id))))
    expect(new Set(looks).size).toBe(PRESETS.length)
  })

  it('resolves an unknown id to the plain defaults', () => {
    expect(sameLook(applyPreset('does-not-exist'), defaultAppearance())).toBe(true)
    expect(applyPreset('does-not-exist').activePreset).toBeNull()
  })

  it('round-trips through export/import', () => {
    const p = applyPreset('solarized')
    // A custom-accent preset over the (palette) default must leave a clean union
    // — no stale `name` carried over from the default it replaced.
    expect(p.themes.light.accent).toEqual({ type: 'custom', hex: '#268bd2' })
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

describe('importAppearance sanitization', () => {
  it('clamps unknown enums and rejects malformed colors / accent', () => {
    const dirty = JSON.stringify({
      version: 99,
      mode: 'neon',
      radius: 'huge',
      widgetRadius: 'chunky',
      density: 'cozy',
      fonts: { sans: 'comic', mono: 'wingdings' },
      themes: {
        light: { accent: { type: 'palette', name: 'octarine' }, neutral: 'beige', surfaces: { bg: 42, text: '#111111' } },
        dark: { accent: { type: 'custom', hex: 'not-a-hex' }, widgets: { up: '#00ff00', down: '' } }
      }
    })
    const p = importAppearance(dirty)!
    expect(p).not.toBeNull()
    expect(p.version).toBe(1)
    expect(p.mode).toBe('system')
    expect(p.radius).toBe('md')
    expect(p.widgetRadius).toBe('lg')
    expect(p.density).toBe('comfortable')
    expect(p.fonts).toEqual({ sans: 'default', mono: 'default' })
    // Unknown palette name / neutral fall back to the defaults.
    expect(p.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
    expect(p.themes.light.neutral).toBe('zinc')
    // A non-string surface is rejected to null.
    expect(p.themes.light.surfaces.bg).toBeNull()
    // A legacy `surfaces.text` migrates into the new text.body rung.
    expect(p.themes.light.text.body).toBe('#111111')
    // A non-hex custom accent can't reach the ramp → default accent instead.
    expect(p.themes.dark.accent).toEqual({ type: 'palette', name: 'green' })
    // Unknown gradient name falls back to the default palette accent.
    const withBadGradient = importAppearance(JSON.stringify({
      themes: { light: { accent: { type: 'gradient', name: 'rainbow' } } }
    }))!
    expect(withBadGradient.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
    // Valid widget color kept; empty string normalised to null (Auto).
    expect(p.themes.dark.widgets.up).toBe('#00ff00')
    expect(p.themes.dark.widgets.down).toBeNull()
  })

  it('preserves a valid custom-hex accent and known palette / neutral', () => {
    const clean = JSON.stringify({
      themes: {
        light: { accent: { type: 'custom', hex: '#268bd2' }, neutral: 'stone' },
        dark: { accent: { type: 'palette', name: 'green' }, neutral: 'slate' }
      }
    })
    const p = importAppearance(clean)!
    expect(p.themes.light.accent).toEqual({ type: 'custom', hex: '#268bd2' })
    expect(p.themes.light.neutral).toBe('stone')
    expect(p.themes.dark.accent).toEqual({ type: 'palette', name: 'green' })
    expect(p.themes.dark.neutral).toBe('slate')
  })

  it('preserves a valid gradient accent', () => {
    const p = importAppearance(JSON.stringify({
      themes: { light: { accent: { type: 'gradient', name: 'aurora' } } }
    }))!
    expect(p.themes.light.accent).toEqual({ type: 'gradient', name: 'aurora' })
    const p2 = importAppearance(JSON.stringify({
      themes: { dark: { accent: { type: 'gradient', name: 'prism' } } }
    }))!
    expect(p2.themes.dark.accent).toEqual({ type: 'gradient', name: 'prism' })
  })
})
