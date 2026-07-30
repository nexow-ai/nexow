// Registry of ThemeDef's per-mode COLOR domains — the one place that knows which
// nullable override groups exist and what each field means. Everything mechanical
// derives from this table: empty groups (defaultTheme), clamping (sanitizeTheme),
// per-section reset + customized checks, the editor's color rows, and the apply
// layer's CSS-var emission. Adding a domain = one ThemeDef field + one entry here
// (+ its `themes.editor.<domain>.*` i18n leaves and a main.css consumer); only
// selector-scoped application that can't be a simple var stays hand-written in
// emitDomainRules / scopedThemeVars.

import type { ThemeDef } from '~/composables/settings/useAppearance'

export interface ThemeDomainField {
  /** i18n leaf under `themes.editor.<domain>.` for the editor row label. */
  label: string
  /** Editor "Auto" seed per mode — what the field renders unthemed. Widgets have
   *  no static fallback: the editor resolves theirs live from widgetTheme(). */
  fallback?: { light: string, dark: string }
  /** Emitted as this CSS var when set; main.css consumes it through a
   *  var(--nexow-*, <default>) fallback. Fields without one are applied by the
   *  hand-written specials (surfaces/text --ui-* mapping, emitDomainRules
   *  selectors, the widget runtime, the profile scoped-theme path). */
  cssVar?: string
}

/** The ThemeDef keys that are per-mode nullable color groups (accent/neutral are
 *  not: they're tagged/enum values with their own handling). The registry's
 *  mapped-type annotation below keeps this union and each group's field keys in
 *  compile-time sync with ThemeDef. */
export type ColorDomainKey =
  | 'surfaces' | 'text' | 'widgets' | 'canvas'
  | 'panels' | 'modal' | 'toast' | 'profile'

export const THEME_COLOR_DOMAINS: {
  [D in ColorDomainKey]: { [K in keyof ThemeDef[D] & string]: ThemeDomainField }
} = {
  surfaces: {
    bg: { label: 'background', fallback: { light: '#ffffff', dark: '#0a0a0a' } },
    elevated: { label: 'elevated', fallback: { light: '#fafafa', dark: '#171717' } },
    border: { label: 'border', fallback: { light: '#e5e5e5', dark: '#262626' } }
  },
  // Text by role → Nuxt UI's text scale. Fallbacks are the per-mode default token
  // colors (zinc-900/700/500 light, white/zinc-200/400 dark).
  text: {
    heading: { label: 'heading', fallback: { light: '#18181b', dark: '#ffffff' } },
    body: { label: 'body', fallback: { light: '#3f3f46', dark: '#e4e4e7' } },
    muted: { label: 'muted', fallback: { light: '#71717a', dark: '#a1a1aa' } }
  },
  // Consumed by the widget runtime (widgetTheme overrides), not CSS. `bg` and
  // `text` are the widget's own surface: unset, they inherit the app's Surfaces →
  // Background and Text → Body, which is why they carry no static fallback here.
  widgets: {
    bg: { label: 'bg' },
    text: { label: 'text' },
    up: { label: 'up' },
    down: { label: 'down' },
    grid: { label: 'grid' },
    accent: { label: 'accent' }
  },
  canvas: {
    bg: { label: 'background', fallback: { light: '#ffffff', dark: '#0a0a0a' }, cssVar: '--nexow-canvas-bg' },
    grid: { label: 'grid', fallback: { light: '#a1a1aa', dark: '#52525b' }, cssVar: '--nexow-canvas-grid' }
  },
  // Panels re-scope --ui-bg/--ui-border on the panel roots (selector rules).
  panels: {
    bg: { label: 'background', fallback: { light: '#ffffff', dark: '#0a0a0a' } },
    border: { label: 'border', fallback: { light: '#e5e5e5', dark: '#262626' } },
    header: { label: 'header', fallback: { light: '#fafafa', dark: '#171717' } }
  },
  modal: {
    bg: { label: 'background', fallback: { light: '#fafafa', dark: '#171717' }, cssVar: '--nexow-modal-bg' },
    border: { label: 'border', fallback: { light: '#e5e5e5', dark: '#3f3f46' }, cssVar: '--nexow-modal-border' },
    overlay: { label: 'overlay', fallback: { light: '#e4e4e7', dark: '#18181b' } }
  },
  toast: {
    bg: { label: 'background', fallback: { light: '#fafafa', dark: '#171717' }, cssVar: '--nexow-toast-bg' },
    border: { label: 'border', fallback: { light: '#e5e5e5', dark: '#3f3f46' }, cssVar: '--nexow-toast-border' },
    text: { label: 'text', fallback: { light: '#3f3f46', dark: '#e4e4e7' } }
  },
  // Applied by profileSurfacePrefs / scopedThemeVars, not the global apply layer.
  // Accent fallbacks = PALETTE_HEX teal/green (literal to keep this module leaf).
  profile: {
    bg: { label: 'background', fallback: { light: '#ffffff', dark: '#0a0a0a' } },
    cardBg: { label: 'cardBg', fallback: { light: '#fafafa', dark: '#171717' } },
    cardBorder: { label: 'cardBorder', fallback: { light: '#e5e5e5', dark: '#262626' } },
    heading: { label: 'heading', fallback: { light: '#18181b', dark: '#ffffff' } },
    accent: { label: 'accent', fallback: { light: '#14b8a6', dark: '#22c55e' } }
  }
}

export const COLOR_DOMAIN_KEYS = Object.keys(THEME_COLOR_DOMAINS) as ColorDomainKey[]

export function domainFieldKeys<D extends ColorDomainKey>(domain: D): (keyof ThemeDef[D] & string)[] {
  return Object.keys(THEME_COLOR_DOMAINS[domain]) as (keyof ThemeDef[D] & string)[]
}

/** A fresh all-null ("Auto") group for `domain` — the domain's default state. */
export function emptyDomain<D extends ColorDomainKey>(domain: D): ThemeDef[D] {
  const out: Record<string, null> = {}
  for (const k of domainFieldKeys(domain)) out[k] = null
  // The groups are interfaces (no index signature), hence the unknown hop.
  return out as unknown as ThemeDef[D]
}
