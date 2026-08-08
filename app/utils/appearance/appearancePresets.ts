// Built-in appearance templates + import/export helpers.
//
// A template is a deep-partial patch resolved over the DEFAULTS (see applyPreset)
// so applying one always produces exactly the look its swatch previews.
// Selecting one stamps `activePreset`; any manual edit clears it back to null
// ("Custom"). Export/import round-trips the full, resolved prefs as JSON so a
// user can share a theme.
//
// EVERY template here must resolve to `requiredTier() === 'free'` — a starting
// point that renders half-gated is a worse first impression than no template at
// all. In practice that means the palette knobs (surfaces, text, canvas, panels,
// widget colours, neutral tint), the type scale (fonts, density, tracking,
// radius) and the free enum members are fair game, while gradient accents,
// aurora, glass panels, non-dot canvas patterns, elevation and the animated
// splash loaders are not. `test/utils/appearance.test.ts` enforces it.

import {
  mergePrefs, sanitizePrefs, defaultAppearance,
  type AppearancePrefs, type ThemeDef, type Accent, type Palette, type Neutral
} from '~/composables/settings/useAppearance'
import { COLOR_DOMAIN_KEYS, emptyDomain, type ColorDomainKey } from '~/themes/domains'

export interface AppearancePreset {
  id: string
  label: string
  patch: () => Partial<AppearancePrefs>
}

/** One half (light or dark) of a template: the accent + neutral, plus whichever
 *  colour domains it repaints. A domain the spec stays silent about renders
 *  "Auto" — derived from the neutral ramp like an untouched theme. */
type ThemeSpec = { [D in ColorDomainKey]?: Partial<ThemeDef[D]> } & {
  accent: Accent
  neutral: Neutral
  /** Tints the WHOLE neutral ramp (chrome, borders, muted text) toward this hue,
   *  which is what makes a template read as one material rather than a recoloured
   *  accent on grey. In light mode it also becomes the page background. */
  neutralCustom?: string
}

const pal = (name: Palette): Accent => ({ type: 'palette', name })
const hex = (value: string): Accent => ({ type: 'custom', hex: value })

/** Build a template's per-mode ThemeDef. Every colour domain is written whole —
 *  nulls where the spec is silent — so a template states a complete look and
 *  can't inherit a stray override from whatever was applied before. */
function theme(spec: ThemeSpec): ThemeDef {
  const out = {
    accent: spec.accent,
    neutral: spec.neutral,
    neutralCustom: spec.neutralCustom ?? null
  } as ThemeDef
  for (const d of COLOR_DOMAIN_KEYS) {
    (out as Record<ColorDomainKey, unknown>)[d] = { ...emptyDomain(d), ...spec[d] }
  }
  return out
}

export const PRESETS: AppearancePreset[] = [
  {
    id: 'nexow',
    label: 'Nexow',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('teal'), neutral: 'zinc' }),
        dark: theme({ accent: pal('green'), neutral: 'zinc' })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable'
    })
  },
  {
    id: 'terminal',
    label: 'Terminal',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('green'), neutral: 'gray' }),
        dark: theme({ accent: pal('green'), neutral: 'neutral', surfaces: { bg: '#0a0a0a' } })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'default', mono: 'jetbrains-mono' }
    })
  },
  {
    id: 'solarized',
    label: 'Solarized',
    patch: () => ({
      themes: {
        light: theme({ accent: hex('#268bd2'), neutral: 'stone', surfaces: { bg: '#fdf6e3' } }),
        dark: theme({ accent: hex('#268bd2'), neutral: 'slate', surfaces: { bg: '#002b36' } })
      },
      radius: 'lg',
      widgetRadius: 'md',
      density: 'comfortable'
    })
  },
  {
    id: 'rosewater',
    label: 'Rosé',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('rose'), neutral: 'stone' }),
        dark: theme({ accent: pal('rose'), neutral: 'zinc' })
      },
      radius: 'xl',
      widgetRadius: 'lg',
      density: 'spacious'
    })
  },

  // ── Below: templates that paint their own surfaces rather than tinting the
  // stock neutral ramp, so each one is a distinct material, not a hue swap. ────
  {
    // Deep indigo night: soft edges, heavy glass, a vignette pulling the widgets
    // forward off the canvas.
    id: 'midnight',
    label: 'Midnight',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#4f46e5'),
          neutral: 'slate',
          neutralCustom: '#8592b5',
          surfaces: { bg: '#f5f7fc', elevated: '#ffffff', border: '#dde3f0' },
          text: { heading: '#141b33', body: '#33405e', muted: '#7381a3' },
          canvas: { bg: '#eef2fa', grid: '#c3cde3' }
        }),
        dark: theme({
          accent: hex('#818cf8'),
          neutral: 'slate',
          neutralCustom: '#3b466b',
          surfaces: { bg: '#0b1020', elevated: '#141a30', border: '#232b45' },
          text: { heading: '#e6ecff', body: '#c3cbe4', muted: '#7c88a8' },
          canvas: { bg: '#080c1a', grid: '#1f2745' },
          widgets: { up: '#4ade80', down: '#fb7185', accent: '#818cf8' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'inter', mono: 'geist-mono' },
      glass: 'heavy',
      canvasPatternScale: 'lg',
      canvasVignette: 'medium'
    })
  },
  {
    // Warm print stock: ink on cream, no grid, no glass, nothing shiny.
    id: 'paper',
    label: 'Paper',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#8a5a2b'),
          neutral: 'stone',
          surfaces: { bg: '#faf6ee', elevated: '#f3ece0', border: '#e2d8c6' },
          text: { heading: '#241f1a', body: '#3d362d', muted: '#8a8072' },
          canvas: { bg: '#f6f1e7', grid: '#ded4c2' },
          panels: { bg: '#f8f3ea', border: '#e2d8c6', header: '#f1e9db' }
        }),
        dark: theme({
          accent: hex('#d9a066'),
          neutral: 'stone',
          surfaces: { bg: '#191714', elevated: '#221f1a', border: '#332e27' },
          text: { heading: '#f4efe6', body: '#ddd5c8', muted: '#948b7c' },
          canvas: { bg: '#151310', grid: '#2a251f' },
          panels: { bg: '#1c1a16', border: '#332e27', header: '#221f1a' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'comfortable',
      fonts: { sans: 'ibm-plex-sans', mono: 'ibm-plex-mono' },
      glass: 'off',
      canvasPattern: 'none',
      canvasVignette: 'off',
      splashLoader: 'horizontal'
    })
  },
  {
    // Loud: near-black, magenta and cyan, tight tracking, a strong vignette.
    id: 'neon',
    label: 'Neon',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#c026d3'),
          neutral: 'zinc',
          neutralCustom: '#9b7fb5',
          surfaces: { bg: '#fbf7ff', elevated: '#f3ebff', border: '#e6d8f7' },
          text: { heading: '#1a0b26', body: '#3d2450', muted: '#7a5c94' },
          canvas: { bg: '#f7f0ff', grid: '#dcc6f2' }
        }),
        dark: theme({
          accent: hex('#ff2bd6'),
          neutral: 'zinc',
          neutralCustom: '#4a2f6b',
          surfaces: { bg: '#07060d', elevated: '#100c1c', border: '#2a1b46' },
          text: { heading: '#f7e9ff', body: '#d6c5ee', muted: '#8b76ad' },
          canvas: { bg: '#05040a', grid: '#3b1d63' },
          widgets: { up: '#00ffc6', down: '#ff2bd6', grid: '#2a1b46', accent: '#22d3ee' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'compact',
      fonts: { sans: 'sora', mono: 'jetbrains-mono' },
      letterSpacing: 'wide',
      glass: 'heavy',
      canvasPatternScale: 'sm',
      canvasVignette: 'strong',
      splashLoader: 'bars'
    })
  },
  {
    // Zero chroma. Square corners, dense type, the accent is a shade of grey.
    id: 'mono',
    label: 'Mono',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#525252'),
          neutral: 'neutral',
          surfaces: { bg: '#ffffff', elevated: '#f5f5f5', border: '#d4d4d4' },
          text: { heading: '#0a0a0a', body: '#262626', muted: '#737373' },
          canvas: { bg: '#fafafa', grid: '#d4d4d4' },
          widgets: { up: '#171717', down: '#a3a3a3', grid: '#e5e5e5' }
        }),
        dark: theme({
          accent: hex('#d4d4d4'),
          neutral: 'neutral',
          surfaces: { bg: '#0a0a0a', elevated: '#171717', border: '#2e2e2e' },
          text: { heading: '#fafafa', body: '#d4d4d4', muted: '#8a8a8a' },
          canvas: { bg: '#050505', grid: '#262626' },
          widgets: { up: '#fafafa', down: '#525252', grid: '#262626' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'geist', mono: 'geist-mono' },
      letterSpacing: 'tight',
      glass: 'off',
      canvasPattern: 'none',
      splashLoader: 'horizontal'
    })
  },
  {
    // Cold north: blue-grey slate, low contrast, everything a half-step softer.
    id: 'arctic',
    label: 'Arctic',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#5e81ac'),
          neutral: 'slate',
          neutralCustom: '#8b98ad',
          surfaces: { bg: '#eceff4', elevated: '#e5e9f0', border: '#d3dae6' },
          text: { heading: '#2e3440', body: '#3b4252', muted: '#6b7789' },
          canvas: { bg: '#e8ecf3', grid: '#c7d0de' }
        }),
        dark: theme({
          accent: hex('#88c0d0'),
          neutral: 'slate',
          neutralCustom: '#4c566a',
          surfaces: { bg: '#2e3440', elevated: '#3b4252', border: '#4c566a' },
          text: { heading: '#eceff4', body: '#d8dee9', muted: '#8f9cb3' },
          canvas: { bg: '#272c36', grid: '#3f4859' },
          widgets: { up: '#a3be8c', down: '#bf616a', accent: '#88c0d0' }
        })
      },
      radius: 'md',
      widgetRadius: 'md',
      density: 'comfortable',
      fonts: { sans: 'inter', mono: 'default' },
      glass: 'light',
      canvasPatternScale: 'md',
      canvasVignette: 'soft'
    })
  },
  {
    // Retro terminal warmth: mustard on bark, compact, faintly 1980s.
    id: 'vintage',
    label: 'Vintage',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#b57614'),
          neutral: 'stone',
          neutralCustom: '#a89984',
          surfaces: { bg: '#fbf1c7', elevated: '#f2e5bc', border: '#e0cfa9' },
          text: { heading: '#3c3836', body: '#504945', muted: '#7c6f64' },
          canvas: { bg: '#f7ebbe', grid: '#ddcba4' },
          widgets: { up: '#79740e', down: '#9d0006' }
        }),
        dark: theme({
          accent: hex('#fabd2f'),
          neutral: 'stone',
          neutralCustom: '#665c54',
          surfaces: { bg: '#282828', elevated: '#3c3836', border: '#504945' },
          text: { heading: '#fbf1c7', body: '#ebdbb2', muted: '#a89984' },
          canvas: { bg: '#1d2021', grid: '#3c3836' },
          widgets: { up: '#b8bb26', down: '#fb4934', accent: '#fabd2f' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'compact',
      fonts: { sans: 'ibm-plex-sans', mono: 'fira-code' },
      glass: 'off',
      canvasPatternScale: 'md',
      splashLoader: 'bars'
    })
  },
  {
    // Violet after dark, with the classic green/pink data pair on widgets.
    id: 'nocturne',
    label: 'Nocturne',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#7c3aed'),
          neutral: 'zinc',
          neutralCustom: '#8d81ab',
          surfaces: { bg: '#f7f5ff', elevated: '#efeaff', border: '#ded4f7' },
          text: { heading: '#241a3d', body: '#3f3163', muted: '#7d70a3' },
          canvas: { bg: '#f3efff', grid: '#d8cdf2' }
        }),
        dark: theme({
          accent: hex('#bd93f9'),
          neutral: 'zinc',
          neutralCustom: '#44475a',
          surfaces: { bg: '#282a36', elevated: '#343746', border: '#44475a' },
          text: { heading: '#f8f8f2', body: '#e2e2dc', muted: '#9aa0b8' },
          canvas: { bg: '#21222c', grid: '#3a3d4e' },
          widgets: { up: '#50fa7b', down: '#ff5555', accent: '#ff79c6' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'dm-sans', mono: 'jetbrains-mono' },
      glass: 'medium',
      canvasVignette: 'soft'
    })
  },
  {
    // Blossom: the airiest template — spacious rhythm, big radii, wide tracking.
    id: 'sakura',
    label: 'Sakura',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#e05a8a'),
          neutral: 'stone',
          neutralCustom: '#b98a97',
          surfaces: { bg: '#fff6f8', elevated: '#ffeef2', border: '#f6dae2' },
          text: { heading: '#3d1f2b', body: '#5c3644', muted: '#9c7280' },
          canvas: { bg: '#fff1f5', grid: '#f3d2dc' }
        }),
        dark: theme({
          accent: hex('#f7a8c4'),
          neutral: 'stone',
          neutralCustom: '#6b4a55',
          surfaces: { bg: '#1a1016', elevated: '#251720', border: '#3a2430' },
          text: { heading: '#ffeef4', body: '#e8ccd7', muted: '#a8808f' },
          canvas: { bg: '#150c11', grid: '#33202b' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'figtree', mono: 'default' },
      letterSpacing: 'wide',
      glass: 'medium',
      canvasPatternScale: 'xl',
      canvasVignette: 'soft'
    })
  },
  {
    // Moss and bark: a green-grey chrome with earthy up/down colours.
    id: 'forest',
    label: 'Forest',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0f8a55'),
          neutral: 'stone',
          neutralCustom: '#7d8b78',
          surfaces: { bg: '#f3f7f1', elevated: '#e9f0e6', border: '#d3e0cd' },
          text: { heading: '#1b2b20', body: '#33463a', muted: '#6f8375' },
          canvas: { bg: '#eff5ec', grid: '#cbdcc4' },
          widgets: { up: '#15803d', down: '#b45309' }
        }),
        dark: theme({
          accent: hex('#4ade80'),
          neutral: 'stone',
          neutralCustom: '#3e4f45',
          surfaces: { bg: '#0f1a14', elevated: '#17251c', border: '#22362a' },
          text: { heading: '#e8f5ec', body: '#c6d9cc', muted: '#7e9487' },
          canvas: { bg: '#0b140f', grid: '#1d2f24' },
          widgets: { up: '#4ade80', down: '#e8894a', accent: '#4ade80' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'manrope', mono: 'source-code-pro' },
      glass: 'light',
      canvasPatternScale: 'lg',
      canvasVignette: 'soft'
    })
  },
  {
    // Terracotta and sand: the warmest, roundest thing in the list.
    id: 'sandstone',
    label: 'Sandstone',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#c2410c'),
          neutral: 'stone',
          neutralCustom: '#b09a86',
          surfaces: { bg: '#fdf7f1', elevated: '#f7ece1', border: '#ecd9c6' },
          text: { heading: '#3b241a', body: '#5b3d2c', muted: '#96786a' },
          canvas: { bg: '#fbf3ea', grid: '#e8d3bd' }
        }),
        dark: theme({
          accent: hex('#f2864a'),
          neutral: 'stone',
          neutralCustom: '#6b584a',
          surfaces: { bg: '#1e1611', elevated: '#2a201a', border: '#3d2e24' },
          text: { heading: '#fbeee3', body: '#e3d0c1', muted: '#a58b78' },
          canvas: { bg: '#181210', grid: '#33261e' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'comfortable',
      fonts: { sans: 'outfit', mono: 'default' },
      glass: 'medium',
      canvasPatternScale: 'lg'
    })
  },
  {
    // Drafting paper: square corners, a fine dot pitch, mono everywhere, and the
    // wide tracking of a technical drawing.
    id: 'blueprint',
    label: 'Blueprint',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0e7490'),
          neutral: 'slate',
          neutralCustom: '#7089a8',
          surfaces: { bg: '#eaf1f8', elevated: '#dfe9f4', border: '#c2d4e8' },
          text: { heading: '#0b2540', body: '#1d3d5c', muted: '#5b7896' },
          canvas: { bg: '#e4edf7', grid: '#a9c3e0' }
        }),
        dark: theme({
          accent: hex('#38bdf8'),
          neutral: 'slate',
          neutralCustom: '#3f5a75',
          surfaces: { bg: '#0b1a2b', elevated: '#112336', border: '#1c3350' },
          text: { heading: '#dbeafe', body: '#b6cde4', muted: '#6f8ba8' },
          canvas: { bg: '#081726', grid: '#173250' },
          widgets: { up: '#38bdf8', down: '#f472b6', grid: '#1c3350' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'ibm-plex-sans', mono: 'ibm-plex-mono' },
      letterSpacing: 'wide',
      glass: 'off',
      canvasPatternScale: 'sm',
      canvasVignette: 'off',
      splashLoader: 'horizontal'
    })
  },
  {
    // Maximum legibility: pure black/white surfaces, hard borders, no blur, no
    // pattern. The accent carries the only colour on screen.
    id: 'contrast',
    label: 'Contrast',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0b57d0'),
          neutral: 'gray',
          surfaces: { bg: '#ffffff', elevated: '#ffffff', border: '#000000' },
          text: { heading: '#000000', body: '#000000', muted: '#3a3a3a' },
          canvas: { bg: '#ffffff', grid: '#000000' },
          panels: { bg: '#ffffff', border: '#000000', header: '#ffffff' },
          modal: { bg: '#ffffff', border: '#000000', overlay: '#3a3a3a' },
          widgets: { up: '#0f7b0f', down: '#c00000', grid: '#000000' }
        }),
        dark: theme({
          accent: hex('#ffd400'),
          neutral: 'gray',
          // Hard light-gray strokes — still high-contrast, never pure white.
          surfaces: { bg: '#000000', elevated: '#000000', border: '#a3a3a3' },
          text: { heading: '#ffffff', body: '#ffffff', muted: '#d0d0d0' },
          canvas: { bg: '#000000', grid: '#a3a3a3' },
          panels: { bg: '#000000', border: '#a3a3a3', header: '#000000' },
          modal: { bg: '#000000', border: '#a3a3a3', overlay: '#000000' },
          widgets: { up: '#00e676', down: '#ff5252', grid: '#a3a3a3' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'comfortable',
      fonts: { sans: 'public-sans', mono: 'roboto-mono' },
      glass: 'off',
      canvasPattern: 'none',
      canvasVignette: 'off',
      splashLoader: 'bars'
    })
  }
]

/** Resolve a preset to the full prefs it represents: its patch over the
 *  DEFAULTS — never over the live prefs, so stale customizations (domain
 *  colors, logo, splash, …) can't bleed through into the applied look. An
 *  unknown id resolves to the plain defaults. Callers that must keep the
 *  current light/dark mode reassign `mode` on the result. */
export function applyPreset(id: string): AppearancePrefs {
  const base = defaultAppearance()
  const preset = PRESETS.find(p => p.id === id)
  if (!preset) return base
  const next = mergePrefs(base, preset.patch())
  next.activePreset = id
  return next
}

export function exportAppearance(prefs: AppearancePrefs): string {
  return JSON.stringify(prefs, null, 2)
}

/** Parse + sanitise imported JSON. Returns null when the text isn't valid JSON;
 *  unknown or invalid fields inside are clamped to defaults by sanitizePrefs (so
 *  e.g. a bad radius can't inject `undefined` into the CSS, nor a bad hex NaN). */
export function importAppearance(text: string): AppearancePrefs | null {
  try {
    const next = sanitizePrefs(JSON.parse(text))
    next.activePreset = null
    return next
  }
  catch {
    return null
  }
}
