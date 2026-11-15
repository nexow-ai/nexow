// Appearance settings: a fully-customizable theme layer on top of Nuxt UI.
//
// Model (per the product): there are exactly two themes — Light and Dark — each
// independently configurable. "System" is not a third theme; it is a switcher
// that follows the OS and shows whichever of the two matches. So we persist two
// `ThemeDef`s plus a handful of global structural settings (radius, density,
// fonts) and a `mode` switch.
//
// How it applies (the "apply layer"): one client-side watcher rebuilds a single
// managed <style id="nexow-appearance"> element. Nuxt UI themes through CSS
// variables that are light/dark aware, so we emit a `:root { … }` block (light
// theme + global tokens) and an `html.dark { … }` block (dark theme). `.dark`
// needs a *selector* — it cannot be expressed with documentElement.style — which
// is exactly why we manage a stylesheet rather than inline styles. The element
// is appended after Nuxt UI's styles and uses the higher-specificity `html.dark`
// selector so our overrides win.
//
// Persistence mirrors useShortcutConfig.ts: useState + a module-level guard +
// localStorage load on the client + a deep watch that writes back.

import { computed, useAppConfig, useColorMode, useState, watch, watchEffect } from '#imports'
import { rampFromHex, rampFromGradient, rgbHueRamp, hexToChromaHue, neutralRampFromHex, isHex, SHADES } from '~/utils/appearance/colorRamp'
import { profilePageThemeOverride, resolveProfileThemePrefs, profileSurfacePrefs } from '~/utils/profile/theme'
import { MAX_THEMES, type UserTheme } from '~/themes/contract'
import { premiumTier, meetsTier, type AppearanceTier } from '~/billing/entitlements'
import {
  THEME_COLOR_DOMAINS, COLOR_DOMAIN_KEYS, domainFieldKeys, emptyDomain,
  type ColorDomainKey, type ThemeDomainField
} from '~/themes/domains'
import {
  FEATURE_TIER, CANVAS_PATTERN_TIER, SPLASH_LOADER_TIER, LOGO_TIER, ELEVATION_TIER,
  WIDGET_SURFACE_TIER, WIDGET_HOVER_TIER, PANEL_GLASS_TIER, AURORA_MOTION_TIER
} from '~/themes/tiers'
import {
  listStoredThemes, putStoredTheme, removeStoredTheme,
  migrateLegacyArray, migrateFromIndexedDb
} from '~/themes/themeStore'
import { syncBrowserThemeColor } from '~/composables/settings/useBrowserThemeColor'

export const PALETTES = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'
] as const
export type Palette = (typeof PALETTES)[number]

export const NEUTRALS = ['slate', 'gray', 'zinc', 'neutral', 'stone'] as const
export type Neutral = (typeof NEUTRALS)[number]
export const DEFAULT_NEUTRAL: Neutral = 'zinc'
export const DEFAULT_LIGHT_ACCENT: Palette = 'teal'
export const DEFAULT_DARK_ACCENT: Palette = 'green'

export function defaultAccentPalette(mode: 'light' | 'dark'): Palette {
  return mode === 'light' ? DEFAULT_LIGHT_ACCENT : DEFAULT_DARK_ACCENT
}

// Base for Nuxt UI's radius scale (--radius-xl = ×3, --radius-2xl = ×4). Keep
// lg/xl modest so chat bubbles and composer shells don't go pill-shaped.
export const RADII = {
  none: '0rem', sm: '0.2rem', md: '0.4rem', lg: '0.5rem', xl: '0.625rem'
} as const
export type RadiusKey = keyof typeof RADII

// Widget boxes round independently of the app chrome, on a slightly larger
// scale; 'lg' (0.75rem) matches the original rounded-xl shell.
export const WIDGET_RADII = {
  none: '0rem', sm: '0.25rem', md: '0.5rem', lg: '0.75rem', xl: '1rem'
} as const
export type WidgetRadiusKey = keyof typeof WIDGET_RADII

// Minimum widget width, in pixels: on a screen too narrow to keep every widget
// this wide, the free canvas reflows into a wrapping flex layout (see
// computeFlowLayout). `off` (0) disables the WIDTH-driven reflow — widgets just
// scale down as before — but not the device-driven one: a phone always wraps,
// because a desktop-authored screen projected onto a handset as a free canvas is
// a grid of unreadable slivers no setting can rescue (see DashboardCanvas).
// `md` (240) is a readable default that still fits two columns on most tablets.
// Consumed in JS by the canvas layout, not as a CSS variable.
export const MIN_WIDGET_WIDTHS = {
  off: 0, sm: 180, md: 240, lg: 320
} as const
export type MinWidgetWidthKey = keyof typeof MIN_WIDGET_WIDTHS

// Representative 500-shade hex per palette, used ONLY for the picker swatches —
// Tailwind's --color-* vars aren't exposed as standalone CSS variables here, so
// the actual theming goes through Nuxt UI's appConfig, not these values.
export const PALETTE_HEX: Record<Palette, string> = {
  red: '#ef4444', orange: '#f97316', amber: '#f59e0b', yellow: '#eab308', lime: '#84cc16',
  green: '#22c55e', emerald: '#10b981', teal: '#14b8a6', cyan: '#06b6d4', sky: '#0ea5e9',
  blue: '#3b82f6', indigo: '#6366f1', violet: '#8b5cf6', purple: '#a855f7', fuchsia: '#d946ef',
  pink: '#ec4899', rose: '#f43f5e'
}

/** Named two- and three-stop gradient accents. The ramp is blended from→to; the
 *  CSS gradient string is exposed as `--nexow-accent-gradient` for chrome that
 *  wants a literal gradient (buttons, glows, borders). */
export const GRADIENT_ACCENTS = [
  'aurora', 'ocean', 'sunset', 'forest', 'fire', 'lavender', 'mint', 'candy', 'nexow',
  'peach', 'glacier', 'ember', 'neon', 'dusk', 'sage', 'berry', 'honey', 'coral', 'electric',
  'moss', 'rosegold', 'midnight', 'tropical', 'wine', 'skyflare', 'copper', 'prism', 'horizon', 'citrus'
] as const
export type GradientAccent = (typeof GRADIENT_ACCENTS)[number]

export interface GradientAccentDef {
  from: string
  to: string
  mid?: string
  angle?: number
}

export const GRADIENT_ACCENT_DEFS: Record<GradientAccent, GradientAccentDef> = {
  aurora: { from: '#22d3ee', mid: '#5b8cff', to: '#b072ff' },
  ocean: { from: '#06b6d4', to: '#1d4ed8' },
  sunset: { from: '#f97316', to: '#ec4899' },
  forest: { from: '#65a30d', to: '#047857' },
  fire: { from: '#ef4444', to: '#f59e0b' },
  lavender: { from: '#8b5cf6', to: '#ec4899' },
  mint: { from: '#10b981', to: '#0284c7' },
  candy: { from: '#d946ef', to: '#f43f5e' },
  nexow: { from: '#0f766e', to: '#15803d' },
  peach: { from: '#fb923c', to: '#f472b6' },
  glacier: { from: '#22d3ee', to: '#4f46e5' },
  ember: { from: '#dc2626', to: '#ea580c' },
  neon: { from: '#a3e635', to: '#22d3ee' },
  dusk: { from: '#6366f1', to: '#f43f5e' },
  sage: { from: '#22c55e', to: '#0e7490' },
  berry: { from: '#be185d', to: '#7c3aed' },
  honey: { from: '#fbbf24', to: '#f97316' },
  coral: { from: '#f43f5e', to: '#fb923c' },
  electric: { from: '#0ea5e9', to: '#d946ef' },
  moss: { from: '#16a34a', to: '#4d7c0f' },
  rosegold: { from: '#f43f5e', to: '#eab308' },
  midnight: { from: '#312e81', to: '#06b6d4' },
  tropical: { from: '#2dd4bf', to: '#facc15' },
  wine: { from: '#881337', to: '#6d28d9' },
  skyflare: { from: '#38bdf8', to: '#f472b6' },
  copper: { from: '#b45309', to: '#ef4444' },
  prism: { from: '#22d3ee', mid: '#8b5cf6', to: '#ec4899' },
  horizon: { from: '#f97316', mid: '#ec4899', to: '#8b5cf6' },
  citrus: { from: '#facc15', mid: '#84cc16', to: '#22c55e' }
}

export function gradientAccentCss(def: GradientAccentDef): string {
  const angle = def.angle ?? 135
  if (def.mid) {
    return `linear-gradient(${angle}deg, ${def.from} 0%, ${def.mid} 38%, ${def.to} 100%)`
  }
  // Pin saturated endpoints so the sweep reads on small buttons and tabs.
  return `linear-gradient(${angle}deg, ${def.from} 0%, ${def.from} 10%, ${def.to} 90%, ${def.to} 100%)`
}
// Per-mode swatch hue: a light shade (300) in light mode, a dark shade (700) in
// dark mode, so the dot previews how that neutral reads in the mode being edited.
export const NEUTRAL_HEX: Record<Neutral, { light: string, dark: string }> = {
  slate: { light: '#cbd5e1', dark: '#334155' },
  gray: { light: '#d1d5db', dark: '#374151' },
  zinc: { light: '#d4d4d8', dark: '#3f3f46' },
  neutral: { light: '#d4d4d4', dark: '#404040' },
  stone: { light: '#d6d3d1', dark: '#44403c' }
}

// Comfortable = browser default (16px) so the out-of-the-box look is unchanged.
export const DENSITIES = {
  compact: '14px', comfortable: '16px', spacious: '18px'
} as const
export type DensityKey = keyof typeof DENSITIES

// Header brand: the full wordmark (logo-black/white.png), the square icon
// (favicon.png), your account avatar (doubles as the account switcher), or nothing.
export const LOGOS = { full: 'Full', short: 'Icon', account: 'Account', none: 'None' } as const
export type LogoMode = keyof typeof LOGOS

// Boot splash progress indicator. `rounded` (ring around the mark), `horizontal`
// (bar below it) and `bars` (three bouncing columns) are the free set; the
// animated rest are tiered in ~/themes/tiers (SPLASH_LOADER_TIER).
export const SPLASH_LOADERS = {
  rounded: 'rounded', horizontal: 'horizontal', bars: 'bars',
  pulse: 'pulse', orbit: 'orbit', shimmer: 'shimmer',
  ripple: 'ripple', comet: 'comet'
} as const
export type SplashLoaderKey = keyof typeof SPLASH_LOADERS

// The dashboard canvas backdrop pattern. Every pattern paints from the Canvas
// domain's `grid` color at `canvasPatternScale`; `dots` is the historical look.
// `noise` and `aurora` are drawn by the canvas backdrop layer rather than the
// element background (they need a mask / their own animated boxes).
export const CANVAS_PATTERNS = {
  dots: 'dots', grid: 'grid', lines: 'lines', crosshatch: 'crosshatch',
  iso: 'iso', rings: 'rings', diamonds: 'diamonds', topo: 'topo', circuit: 'circuit',
  noise: 'noise', none: 'none'
} as const
export type CanvasPatternKey = keyof typeof CANVAS_PATTERNS

/** Pattern cell size in px — an enum (not a free slider) so it sanitizes and
 *  resets like every other structural pref. `md` (22px) is the historical grid. */
export const CANVAS_PATTERN_SCALES = { sm: 14, md: 22, lg: 34, xl: 48 } as const
export type CanvasPatternScaleKey = keyof typeof CANVAS_PATTERN_SCALES

/** Vignette: a soft darkening at the canvas edges that pushes the widgets
 *  forward. Painted by the canvas backdrop layer; 0 renders no element at all. */
export const CANVAS_VIGNETTES = { off: 0, soft: 0.2, medium: 0.36, strong: 0.58 } as const
export type CanvasVignetteKey = keyof typeof CANVAS_VIGNETTES

/** How hard the aurora blows. `strength` scales the blobs' tint, `pace` scales
 *  their drift duration (higher = slower), `blur` their softness. `balanced` is
 *  the aurora exactly as it has always looked, so it stays free. */
export const AURORA_MOTIONS = {
  calm: { strength: 0.55, pace: 1.7, blur: 90 },
  balanced: { strength: 1, pace: 1, blur: 72 },
  vivid: { strength: 1.5, pace: 0.66, blur: 60 },
  storm: { strength: 2, pace: 0.4, blur: 48 }
} as const
export type AuroraMotionKey = keyof typeof AURORA_MOTIONS

/** Letter spacing across the whole UI. Small numbers on purpose — typography
 *  this dense turns unreadable fast, and the canvas geometry is measured in px. */
export const LETTER_SPACINGS = {
  tight: '-0.012em', normal: '0em', wide: '0.018em', wider: '0.035em'
} as const
export type LetterSpacingKey = keyof typeof LETTER_SPACINGS

/** Shadow depth multiplier for every floating surface (widgets, panels, modals,
 *  toasts, the dock). `raised` (×1) is the shipped depth, so it's the free one. */
export const ELEVATIONS = { flat: 0, soft: 0.55, raised: 1, dramatic: 1.75 } as const
export type ElevationKey = keyof typeof ELEVATIONS

/** Glass strength for modals / toasts / the dock: how far the backdrop blurs and
 *  how much surface tint sits under it (less blur needs more tint to stay
 *  readable). `medium` is the shipped look. */
export const GLASS_LEVELS = {
  off: { blur: 0, tint: 97 },
  light: { blur: 16, tint: 80 },
  medium: { blur: 48, tint: 58 },
  heavy: { blur: 84, tint: 40 }
} as const
export type GlassLevelKey = keyof typeof GLASS_LEVELS

/** Frosted side panels: blur radius + how translucent the panel surface goes.
 *  `off` leaves the panels fully opaque (the shipped look). */
export const PANEL_GLASS = {
  off: { blur: 0, tint: 100 },
  soft: { blur: 14, tint: 86 },
  medium: { blur: 28, tint: 72 },
  heavy: { blur: 48, tint: 56 }
} as const
export type PanelGlassKey = keyof typeof PANEL_GLASS

/** The lit panel edge's travelling highlight: how far the light bleeds into the
 *  panel, how tall the comet's head is as a share of the panel, the
 *  background-positions it enters and leaves at (percentages, so the travel
 *  scales with the panel's height), and how long one pass takes. The chrome
 *  accent's comet in a column — see `@keyframes nexow-panel-beam`. */
const PANEL_BEAM = { width: '12px', head: '34%', from: '-60%', to: '170%', cycle: '6s' } as const
/** One full trip around the hue wheel. Long on purpose: the switch is meant
 *  to ease from colour to colour, not flash through them. */
const RGB_CYCLE = '36s'

/** The widget box shell. `default` is the shipped translucent-elevated look;
 *  the rest re-paint `.widget-shell` from the apply layer. */
export const WIDGET_SURFACES = {
  default: 'default', solid: 'solid', glass: 'glass', outline: 'outline'
} as const
export type WidgetSurfaceKey = keyof typeof WIDGET_SURFACES

/** What a widget box does under the pointer. `default` keeps the shipped
 *  shadow-only hover. */
export const WIDGET_HOVERS = {
  default: 'default', none: 'none', lift: 'lift', glow: 'glow'
} as const
export type WidgetHoverKey = keyof typeof WIDGET_HOVERS

// ---- premium (Supporter / Sponsor) appearance ------------------------------
// The values below are only APPLIED at or above their tier. They are still saved,
// exported and published verbatim — a lapsed subscription must not silently rewrite
// someone's themes, and re-subscribing has to bring the look straight back. The
// downgrade happens in `gatePremiumPrefs`, at the single point where prefs become
// pixels, so installed marketplace themes and imported bundles are covered too.
//
// WHICH tier each control needs is declared once in ~/themes/tiers; this module
// only knows how to fold an out-of-reach value back to something free.

/** Canvas patterns beyond the default dot grid (any paid tier). */
export const PREMIUM_CANVAS_PATTERNS: readonly CanvasPatternKey[] =
  (Object.keys(CANVAS_PATTERNS) as CanvasPatternKey[]).filter(k => CANVAS_PATTERN_TIER[k] !== 'free')
/** Animated boot loaders; the static ring, bar and columns stay free. */
export const PREMIUM_SPLASH_LOADERS: readonly SplashLoaderKey[] =
  (Object.keys(SPLASH_LOADERS) as SplashLoaderKey[]).filter(k => SPLASH_LOADER_TIER[k] !== 'free')
/** Brand-slot modes beyond the built-in Nexow mark / wordmark. */
export const PREMIUM_LOGOS: readonly LogoMode[] =
  (Object.keys(LOGOS) as LogoMode[]).filter(k => LOGO_TIER[k] !== 'free')

export function isPremiumCanvasPattern(v: CanvasPatternKey): boolean { return CANVAS_PATTERN_TIER[v] !== 'free' }
export function isPremiumSplashLoader(v: SplashLoaderKey): boolean { return SPLASH_LOADER_TIER[v] !== 'free' }
export function isPremiumLogo(v: LogoMode): boolean { return LOGO_TIER[v] !== 'free' }

/** The tier `p` needs to render exactly as authored — 'free' when nothing in it
 *  is gated. Drives the "this theme needs Supporter" hint on a locked theme. */
export function requiredTier(p: AppearancePrefs): AppearanceTier {
  let need: AppearanceTier = 'free'
  const raise = (t: AppearanceTier) => { if (!meetsTier(need, t)) need = t }
  raise(CANVAS_PATTERN_TIER[p.canvasPattern])
  raise(SPLASH_LOADER_TIER[p.splashLoader])
  raise(LOGO_TIER[p.logo])
  raise(ELEVATION_TIER[p.elevation])
  raise(WIDGET_SURFACE_TIER[p.widgetSurface])
  raise(WIDGET_HOVER_TIER[p.widgetHover])
  raise(PANEL_GLASS_TIER[p.panelGlass])
  if (p.canvasAurora) {
    raise(FEATURE_TIER.canvasAurora)
    raise(AURORA_MOTION_TIER[p.auroraMotion])
  }
  if (p.panelGlow) raise(FEATURE_TIER.panelGlow)
  if (p.panelEdgeBeam) raise(FEATURE_TIER.panelEdgeBeam)
  if (p.profileGlow) raise(FEATURE_TIER.profileGlow)
  if (p.rgbMode) raise(FEATURE_TIER.rgbMode)
  if (p.splashAvatar) raise(FEATURE_TIER.splashAvatar)
  for (const k of ['light', 'dark'] as const) {
    const a = p.themes[k].accent
    if (a.type === 'gradient') raise(FEATURE_TIER.gradientAccent)
    if (a.type === 'customGradient') raise(FEATURE_TIER.customGradient)
  }
  return need
}

/** Whether `p` asks for anything the free tier doesn't render. */
export function usesPremiumAppearance(p: AppearancePrefs): boolean {
  return requiredTier(p) !== 'free'
}

/** An accent an out-of-tier account can still render. A gradient folds to a flat
 *  custom hex of its FIRST STOP rather than to the default palette: the colour
 *  someone picked is the part of the choice we can still honour. */
function gateAccent(a: Accent, tier: AppearanceTier): Accent {
  if (a.type === 'gradient' && !meetsTier(tier, FEATURE_TIER.gradientAccent)) {
    return { type: 'custom', hex: GRADIENT_ACCENT_DEFS[a.name].from }
  }
  if (a.type === 'customGradient' && !meetsTier(tier, FEATURE_TIER.customGradient)) {
    // A Supporter keeps the gradient, just from the built-in set's machinery:
    // their tier bought gradients, only the BUILDER is Sponsor. Below that it
    // flattens like any other gradient.
    return meetsTier(tier, FEATURE_TIER.gradientAccent)
      ? a
      : { type: 'custom', hex: a.from }
  }
  return a
}

/** Fold one enum value back to `fallback` when `tier` can't reach it. */
function gateEnum<K extends string>(
  value: K, tiers: Record<K, AppearanceTier>, tier: AppearanceTier, fallback: K
): K {
  return meetsTier(tier, tiers[value]) ? value : fallback
}

/** The prefs as they should actually be RENDERED. Accounts at or above every
 *  tier `p` asks for get it unchanged (identity, no clone); everyone else gets
 *  the out-of-reach fields folded back. Never persisted — see the note above. */
export function gatePremiumPrefs(p: AppearancePrefs, tier: AppearanceTier): AppearancePrefs {
  if (meetsTier(tier, requiredTier(p))) return p
  const d = defaultAppearance()
  const themes = { light: p.themes.light, dark: p.themes.dark }
  for (const k of ['light', 'dark'] as const) {
    const accent = gateAccent(themes[k].accent, tier)
    if (accent !== themes[k].accent) themes[k] = { ...themes[k], accent }
  }
  return {
    ...p,
    themes,
    canvasPattern: gateEnum(p.canvasPattern, CANVAS_PATTERN_TIER, tier, d.canvasPattern),
    canvasAurora: p.canvasAurora && meetsTier(tier, FEATURE_TIER.canvasAurora),
    auroraMotion: gateEnum(p.auroraMotion, AURORA_MOTION_TIER, tier, d.auroraMotion),
    splashLoader: gateEnum(p.splashLoader, SPLASH_LOADER_TIER, tier, d.splashLoader),
    logo: gateEnum(p.logo, LOGO_TIER, tier, d.logo),
    elevation: gateEnum(p.elevation, ELEVATION_TIER, tier, d.elevation),
    widgetSurface: gateEnum(p.widgetSurface, WIDGET_SURFACE_TIER, tier, d.widgetSurface),
    widgetHover: gateEnum(p.widgetHover, WIDGET_HOVER_TIER, tier, d.widgetHover),
    panelGlass: gateEnum(p.panelGlass, PANEL_GLASS_TIER, tier, d.panelGlass),
    panelGlow: p.panelGlow && meetsTier(tier, FEATURE_TIER.panelGlow),
    panelEdgeBeam: p.panelEdgeBeam && meetsTier(tier, FEATURE_TIER.panelEdgeBeam),
    profileGlow: p.profileGlow && meetsTier(tier, FEATURE_TIER.profileGlow),
    rgbMode: p.rgbMode && meetsTier(tier, FEATURE_TIER.rgbMode),
    splashAvatar: p.splashAvatar && meetsTier(tier, FEATURE_TIER.splashAvatar)
  }
}

/** Nullable overrides for the boot splash in each mode; null falls back to the
 *  built-in black-on-white / white-on-zinc defaults. */
export interface SplashLoaderThemeColors { fill: string | null, bg: string | null }
export const SPLASH_LOADER_COLOR_DEFAULTS = {
  light: { fill: '#000000', bg: '#ffffff' },
  dark: { fill: '#ffffff', bg: '#18181b' }
} as const

function defaultSplashLoaderColors(): { light: SplashLoaderThemeColors, dark: SplashLoaderThemeColors } {
  return { light: { fill: null, bg: null }, dark: { fill: null, bg: null } }
}

export function resolveSplashLoaderColors(
  colors: { light: SplashLoaderThemeColors, dark: SplashLoaderThemeColors } | undefined,
  mode: 'light' | 'dark'
): { fill: string, bg: string } {
  const fallback = SPLASH_LOADER_COLOR_DEFAULTS[mode]
  const picked = colors?.[mode]
  return {
    fill: picked?.fill ?? fallback.fill,
    bg: picked?.bg ?? fallback.bg
  }
}

/** Boot splash colors read before Vue loads (spa-loading-template.html).
 *  First visit (no saved prefs) stays neutral black/white; returning users get
 *  the active theme accent for the progress ring unless explicitly overridden. */
export function resolveBootSplashColors(
  prefs: AppearancePrefs | null,
  mode: 'light' | 'dark'
): { fill: string, bg: string } {
  const fallback = SPLASH_LOADER_COLOR_DEFAULTS[mode]
  if (!prefs) return { fill: fallback.fill, bg: fallback.bg }

  const picked = prefs.splashLoaderColors?.[mode]
  const bg = picked?.bg ?? fallback.bg
  if (picked?.fill) return { fill: picked.fill, bg }

  const accent = prefs.themes?.[mode]?.accent
  if (accent) {
    if (accent.type === 'custom' && isHex(accent.hex)) return { fill: accent.hex.trim(), bg }
    if (accent.type === 'palette' && PALETTE_HEX[accent.name]) return { fill: PALETTE_HEX[accent.name], bg }
    if (accent.type === 'gradient' && GRADIENT_ACCENT_DEFS[accent.name]) {
      return { fill: GRADIENT_ACCENT_DEFS[accent.name].from, bg }
    }
    if (accent.type === 'customGradient' && isHex(accent.from)) {
      return { fill: accent.from.trim(), bg }
    }
  }

  return { fill: fallback.fill, bg }
}

// Font families are declared as `--font-*` theme tokens in main.css so @nuxt/fonts
// detects and loads them; here we map a key to the var (with a system fallback).
export const SANS_FONTS: Record<string, { label: string; stack: string }> = {
  default: { label: 'System', stack: 'ui-sans-serif, system-ui, sans-serif' },
  inter: { label: 'Inter', stack: 'var(--font-inter)' },
  geist: { label: 'Geist', stack: 'var(--font-geist)' },
  'public-sans': { label: 'Public Sans', stack: 'var(--font-public-sans)' },
  manrope: { label: 'Manrope', stack: 'var(--font-manrope)' },
  'dm-sans': { label: 'DM Sans', stack: 'var(--font-dm-sans)' },
  figtree: { label: 'Figtree', stack: 'var(--font-figtree)' },
  'ibm-plex-sans': { label: 'IBM Plex Sans', stack: 'var(--font-ibm-plex-sans)' },
  outfit: { label: 'Outfit', stack: 'var(--font-outfit)' },
  sora: { label: 'Sora', stack: 'var(--font-sora)' }
}
export const MONO_FONTS: Record<string, { label: string; stack: string }> = {
  default: { label: 'System Mono', stack: 'ui-monospace, monospace' },
  'jetbrains-mono': { label: 'JetBrains Mono', stack: 'var(--font-jetbrains-mono)' },
  'geist-mono': { label: 'Geist Mono', stack: 'var(--font-geist-mono)' },
  'fira-code': { label: 'Fira Code', stack: 'var(--font-fira-code)' },
  'ibm-plex-mono': { label: 'IBM Plex Mono', stack: 'var(--font-ibm-plex-mono)' },
  'source-code-pro': { label: 'Source Code Pro', stack: 'var(--font-source-code-pro)' },
  'roboto-mono': { label: 'Roboto Mono', stack: 'var(--font-roboto-mono)' }
}

export type Accent =
  | { type: 'palette', name: Palette }
  | { type: 'custom', hex: string }
  | { type: 'gradient', name: GradientAccent }
  /** A gradient the user built themselves (Sponsor). Same shape as a
   *  GradientAccentDef, inlined into the theme so it travels with an export. */
  | { type: 'customGradient', from: string, to: string, mid: string | null, angle: number }

/** The gradient definition behind any gradient-flavoured accent. */
export function accentGradientDef(accent: Accent): GradientAccentDef | null {
  if (accent.type === 'gradient') return GRADIENT_ACCENT_DEFS[accent.name]
  if (accent.type === 'customGradient') {
    return { from: accent.from, to: accent.to, mid: accent.mid ?? undefined, angle: accent.angle }
  }
  return null
}

/** Representative hex for swatches / boot splash (first gradient stop). */
export function resolveAccentHex(accent: Accent): string {
  if (accent.type === 'palette') return PALETTE_HEX[accent.name]
  if (accent.type === 'custom') return accent.hex
  return accentGradientDef(accent)!.from
}

export function accentSwatchBackground(accent: Accent): string {
  const def = accentGradientDef(accent)
  return def ? gradientAccentCss(def) : resolveAccentHex(accent)
}

/** The angles a custom gradient may take — an enum, so it clamps and resets like
 *  every other structural pref instead of admitting arbitrary numbers. */
export const GRADIENT_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315] as const
export const DEFAULT_GRADIENT_ANGLE = 135

export interface Surfaces { bg: string | null, elevated: string | null, border: string | null }
/** Text colors by role, mapped onto Nuxt UI's text scale: heading →
 *  `--ui-text-highlighted` (titles), body → `--ui-text` (+ toned), muted →
 *  `--ui-text-muted` (+ dimmed). Together they cover every rung the app renders. */
export interface TextColors { heading: string | null, body: string | null, muted: string | null }
/** The palette handed to a generated widget. `bg`/`text` override the widget's own
 *  surface (unset, they inherit the app's Surfaces → Background / Text → Body). */
export interface WidgetColors {
  bg: string | null
  text: string | null
  up: string | null
  down: string | null
  grid: string | null
  accent: string | null
}

// Per-domain override groups: every field is nullable and falls back to the base
// look ("Auto"), so a theme only carries what it customizes. Colors are per-mode
// (one group in each ThemeDef half), mirroring surfaces/text/widgets.
/** The dashboard canvas: background + dot-grid color (.canvas-grid). */
export interface CanvasColors { bg: string | null, grid: string | null }
/** Side panels (.chrome-panel-stack > aside): background, borders, title bar. */
export interface PanelColors { bg: string | null, border: string | null, header: string | null }
/** Modals (.modal-glass / overlay): a set background replaces the glass gradient. */
export interface ModalColors { bg: string | null, border: string | null, overlay: string | null }
/** Toasts (.toast-glass / .nexow-toast-root). */
export interface ToastColors { bg: string | null, border: string | null, text: string | null }
/** The public profile surface (page + post cards) when this theme is the
 *  profile theme — consumed by the profile-page override and scopedThemeVars. */
export interface ProfileColors {
  bg: string | null
  cardBg: string | null
  cardBorder: string | null
  heading: string | null
  accent: string | null
}

export interface ThemeDef {
  accent: Accent
  neutral: Neutral
  /** A custom hex that overrides the named neutral palette with a tinted-gray
   *  ramp; `null` uses the `neutral` palette. */
  neutralCustom: string | null
  surfaces: Surfaces
  text: TextColors
  widgets: WidgetColors
  canvas: CanvasColors
  panels: PanelColors
  modal: ModalColors
  toast: ToastColors
  profile: ProfileColors
}

export interface AppearancePrefs {
  version: 1
  mode: 'light' | 'dark' | 'system'
  themes: { light: ThemeDef, dark: ThemeDef }
  radius: RadiusKey
  widgetRadius: WidgetRadiusKey
  minWidgetWidth: MinWidgetWidthKey
  density: DensityKey
  logo: LogoMode
  fonts: { sans: string, mono: string }
  /** UI-wide tracking. Structural (not per-mode) like radius and density. */
  letterSpacing: LetterSpacingKey
  /** Shadow depth across every floating surface. */
  elevation: ElevationKey
  /** Blur + tint of the glass surfaces (modals, toasts, dock). */
  glass: GlassLevelKey
  /** Canvas backdrop pattern + its cell size (colors live in ThemeDef.canvas). */
  canvasPattern: CanvasPatternKey
  canvasPatternScale: CanvasPatternScaleKey
  /** Slow drifting accent glow behind the canvas pattern. */
  canvasAurora: boolean
  /** How strong and how fast that glow drifts. */
  auroraMotion: AuroraMotionKey
  /** Edge darkening around the canvas. */
  canvasVignette: CanvasVignetteKey
  /** The widget box shell + what it does under the pointer. */
  widgetSurface: WidgetSurfaceKey
  widgetHover: WidgetHoverKey
  /** Frosted side panels, and an accent bloom along their edge. */
  panelGlass: PanelGlassKey
  panelGlow: boolean
  /** Stroke the open panels' left border in the accent instead of the neutral
   *  border color — the same hue the chrome accent rule is drawn in. */
  panelAccentBorder: boolean
  /** Turn that same left border into a LIT line, with a beam travelling down it
   *  the way the chrome accent's comet runs along the chrome rules. */
  panelEdgeBeam: boolean
  /** Animated accent aura behind the public profile page. */
  profileGlow: boolean
  /** Sweep the accent through the whole spectrum, like a live RGB LED strip. */
  rgbMode: boolean
  splashLoader: SplashLoaderKey
  splashLoaderColors: { light: SplashLoaderThemeColors, dark: SplashLoaderThemeColors }
  /** Your profile picture in the middle of the boot splash, in place of the Nexow
   *  mark. The splash paints before auth, so it reads a device-local cache of the
   *  avatar URL (~/utils/appearance/splashAvatar) and falls back to the mark. */
  splashAvatar: boolean
  activePreset: string | null
}

// Named themes (a name + description + a full appearance snapshot) are modelled
// by `UserTheme` in ~/themes/contract and persisted one-localStorage-key-per-theme
// by ~/themes/themeStore, so each theme syncs as its own unit.
export type { UserTheme } from '~/themes/contract'

function defaultTheme(mode: 'light' | 'dark'): ThemeDef {
  // Color domains default to all-null ("Auto") straight from the registry.
  const t = {
    accent: { type: 'palette', name: defaultAccentPalette(mode) },
    neutral: DEFAULT_NEUTRAL,
    neutralCustom: null
  } as ThemeDef
  for (const d of COLOR_DOMAIN_KEYS) (t as Record<ColorDomainKey, ThemeDef[ColorDomainKey]>)[d] = emptyDomain(d)
  return t
}

export function defaultAppearance(): AppearancePrefs {
  return {
    version: 1,
    mode: 'system',
    themes: { light: defaultTheme('light'), dark: defaultTheme('dark') },
    radius: 'md',
    widgetRadius: 'lg',
    minWidgetWidth: 'md',
    density: 'comfortable',
    logo: 'short',
    fonts: { sans: 'default', mono: 'default' },
    letterSpacing: 'normal',
    elevation: 'raised',
    glass: 'medium',
    canvasPattern: 'dots',
    canvasPatternScale: 'md',
    canvasAurora: false,
    auroraMotion: 'balanced',
    canvasVignette: 'off',
    widgetSurface: 'default',
    widgetHover: 'default',
    panelGlass: 'off',
    panelGlow: false,
    panelAccentBorder: false,
    panelEdgeBeam: false,
    profileGlow: false,
    rgbMode: false,
    splashLoader: 'rounded',
    splashLoaderColors: defaultSplashLoaderColors(),
    splashAvatar: false,
    activePreset: null
  }
}

/** These sections drive the per-section reset controls in the UI: every color
 *  domain from the registry, plus the structural / tagged-value sections. */
export type ResettableSection =
  | ColorDomainKey
  | 'accent' | 'neutral' | 'radius' | 'minWidgetWidth'
  | 'density' | 'logo' | 'splashLoader' | 'fonts' | 'canvasPattern'
  | 'letterSpacing' | 'elevation' | 'glass' | 'panelSurface' | 'profileGlow'

// Deep merge of a partial onto a full prefs object (used by presets + migrate).
function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
// structuredClone() throws DataCloneError on a Vue reactive proxy, and `base`
// below is usually `prefs.value` (reactive, via useState). Prefs is JSON-safe —
// it's persisted to localStorage the same way — so clone through JSON, which
// reads cleanly through the proxy and never trips on the Proxy object itself.
function clonePlain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}
// Keys whose value is a tagged union (or otherwise must be swapped wholesale, not
// deep-merged): recursing would leave a stale key from the other branch behind —
// e.g. merging a custom-hex accent over a palette accent would keep the old
// `name` alongside the new `hex`, producing a malformed union.
const ATOMIC_KEYS = new Set(['accent'])
export function mergePrefs(base: AppearancePrefs, patch: unknown): AppearancePrefs {
  const out = clonePlain(base) as unknown as Record<string, unknown>
  const apply = (target: Record<string, unknown>, src: Record<string, unknown>) => {
    for (const k of Object.keys(src)) {
      const next = src[k]
      const prev = target[k]
      if (!ATOMIC_KEYS.has(k) && isObj(next) && isObj(prev)) apply(prev, next)
      else target[k] = isObj(next) ? clonePlain(next) : next
    }
  }
  if (isObj(patch)) apply(out, patch)
  return out as unknown as AppearancePrefs
}

// Clamp an arbitrary parsed object into a well-formed AppearancePrefs: every enum
// field falls back to its default when unrecognised, the accent union is rebuilt
// (rejecting an unknown palette or a non-hex custom value), and surface/widget
// colors must be non-empty strings or null. Used on localStorage load and on
// import so a stale or hand-edited blob can never inject `undefined` into the CSS
// or NaN into the ramp.
function inEnum<T extends string>(v: unknown, members: object, fallback: T): T {
  // own-property only: `v in members` would accept inherited keys like
  // 'toString'/'constructor' and inject a function into the CSS var.
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(members, v) ? (v as T) : fallback
}
function sanitizeAccent(a: unknown, mode: 'light' | 'dark'): Accent {
  if (isObj(a)) {
    if (a.type === 'palette' && (PALETTES as readonly string[]).includes(a.name as string)) {
      return { type: 'palette', name: a.name as Palette }
    }
    if (a.type === 'custom' && isHex(a.hex)) return { type: 'custom', hex: a.hex.trim() }
    if (a.type === 'gradient' && (GRADIENT_ACCENTS as readonly string[]).includes(a.name as string)) {
      return { type: 'gradient', name: a.name as GradientAccent }
    }
    // A built gradient needs both endpoints to mean anything; the mid stop is
    // optional and the angle snaps to the offered set (an arbitrary number here
    // would go straight into a CSS gradient string).
    if (a.type === 'customGradient' && isHex(a.from) && isHex(a.to)) {
      const angle = Number(a.angle)
      return {
        type: 'customGradient',
        from: (a.from as string).trim(),
        to: (a.to as string).trim(),
        mid: isHex(a.mid) ? (a.mid as string).trim() : null,
        angle: (GRADIENT_ANGLES as readonly number[]).includes(angle) ? angle : DEFAULT_GRADIENT_ANGLE
      }
    }
  }
  return defaultTheme(mode).accent
}
function sanitizeColors<K extends string>(src: unknown, keys: readonly K[]): Record<K, string | null> {
  const o = isObj(src) ? src : {}
  const out = {} as Record<K, string | null>
  for (const k of keys) out[k] = typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string) : null
  return out
}
function sanitizeTheme(t: unknown, mode: 'light' | 'dark'): ThemeDef {
  const o = isObj(t) ? t : {}
  const out = {
    accent: sanitizeAccent(o.accent, mode),
    neutral: inEnum<Neutral>(o.neutral, NEUTRAL_HEX, DEFAULT_NEUTRAL),
    neutralCustom: isHex(o.neutralCustom) ? (o.neutralCustom as string).trim() : null
  } as ThemeDef
  for (const d of COLOR_DOMAIN_KEYS) {
    (out as Record<ColorDomainKey, ThemeDef[ColorDomainKey]>)[d] = sanitizeColors(o[d], domainFieldKeys(d)) as ThemeDef[ColorDomainKey]
  }
  // Migrate a legacy single `surfaces.text` (old schema) into the body rung.
  const legacy = isObj(o.surfaces) && typeof o.surfaces.text === 'string' && o.surfaces.text.trim() ? o.surfaces.text : null
  if (!out.text.body && legacy) out.text.body = legacy
  return out
}
function sanitizeSplashLoaderColors(input: unknown): { light: SplashLoaderThemeColors, dark: SplashLoaderThemeColors } {
  const pick = (src: unknown, key: 'fill' | 'bg'): string | null => {
    const o = isObj(src) ? src : {}
    return isHex(o[key]) ? String(o[key]).trim() : null
  }
  const o = isObj(input) ? input : {}
  return {
    light: { fill: pick(o.light, 'fill'), bg: pick(o.light, 'bg') },
    dark: { fill: pick(o.dark, 'fill'), bg: pick(o.dark, 'bg') }
  }
}
const MODES = ['light', 'dark', 'system'] as const
export function sanitizePrefs(input: unknown): AppearancePrefs {
  const d = defaultAppearance()
  const o = isObj(input) ? input : {}
  const themes = isObj(o.themes) ? o.themes : {}
  const fonts = isObj(o.fonts) ? o.fonts : {}
  return {
    version: 1,
    mode: (MODES as readonly string[]).includes(String(o.mode)) ? (o.mode as AppearancePrefs['mode']) : d.mode,
    themes: { light: sanitizeTheme(themes.light, 'light'), dark: sanitizeTheme(themes.dark, 'dark') },
    radius: inEnum<RadiusKey>(o.radius, RADII, d.radius),
    widgetRadius: inEnum<WidgetRadiusKey>(o.widgetRadius, WIDGET_RADII, d.widgetRadius),
    minWidgetWidth: inEnum<MinWidgetWidthKey>(o.minWidgetWidth, MIN_WIDGET_WIDTHS, d.minWidgetWidth),
    density: inEnum<DensityKey>(o.density, DENSITIES, d.density),
    logo: inEnum<LogoMode>(o.logo, LOGOS, d.logo),
    fonts: {
      sans: inEnum(fonts.sans, SANS_FONTS, d.fonts.sans),
      mono: inEnum(fonts.mono, MONO_FONTS, d.fonts.mono)
    },
    letterSpacing: inEnum<LetterSpacingKey>(o.letterSpacing, LETTER_SPACINGS, d.letterSpacing),
    elevation: inEnum<ElevationKey>(o.elevation, ELEVATIONS, d.elevation),
    glass: inEnum<GlassLevelKey>(o.glass, GLASS_LEVELS, d.glass),
    canvasPattern: inEnum<CanvasPatternKey>(o.canvasPattern, CANVAS_PATTERNS, d.canvasPattern),
    canvasPatternScale: inEnum<CanvasPatternScaleKey>(o.canvasPatternScale, CANVAS_PATTERN_SCALES, d.canvasPatternScale),
    canvasAurora: typeof o.canvasAurora === 'boolean' ? o.canvasAurora : d.canvasAurora,
    auroraMotion: inEnum<AuroraMotionKey>(o.auroraMotion, AURORA_MOTIONS, d.auroraMotion),
    canvasVignette: inEnum<CanvasVignetteKey>(o.canvasVignette, CANVAS_VIGNETTES, d.canvasVignette),
    widgetSurface: inEnum<WidgetSurfaceKey>(o.widgetSurface, WIDGET_SURFACES, d.widgetSurface),
    widgetHover: inEnum<WidgetHoverKey>(o.widgetHover, WIDGET_HOVERS, d.widgetHover),
    panelGlass: inEnum<PanelGlassKey>(o.panelGlass, PANEL_GLASS, d.panelGlass),
    panelGlow: typeof o.panelGlow === 'boolean' ? o.panelGlow : d.panelGlow,
    panelAccentBorder: typeof o.panelAccentBorder === 'boolean' ? o.panelAccentBorder : d.panelAccentBorder,
    panelEdgeBeam: typeof o.panelEdgeBeam === 'boolean' ? o.panelEdgeBeam : d.panelEdgeBeam,
    profileGlow: typeof o.profileGlow === 'boolean' ? o.profileGlow : d.profileGlow,
    rgbMode: typeof o.rgbMode === 'boolean' ? o.rgbMode : d.rgbMode,
    splashLoader: inEnum<SplashLoaderKey>(o.splashLoader, SPLASH_LOADERS, d.splashLoader),
    splashLoaderColors: sanitizeSplashLoaderColors(o.splashLoaderColors),
    splashAvatar: typeof o.splashAvatar === 'boolean' ? o.splashAvatar : d.splashAvatar,
    activePreset: typeof o.activePreset === 'string' ? o.activePreset : null
  }
}

/**
 * Versioned structural migration for stored prefs, run BEFORE sanitizePrefs so
 * shape changes (renamed/restructured fields) have a defined home separate from
 * sanitize (which only clamps/defaults values). Branch on `input.version` here as
 * the schema grows. The one existing structural fix-up (legacy `surfaces.text` ->
 * `text.body`) is applied defensively inside sanitizeTheme today; new structural
 * migrations belong here (SCALABILITY_FINDINGS #26).
 */
function migratePrefs(input: unknown): unknown {
  if (!isObj(input)) return input
  const v = typeof input.version === 'number' ? input.version : 0
  // if (v < 2) { /* transform v1 -> v2 */ }
  void v
  return input
}

const STORAGE_KEY = 'nexow-appearance'
// useState id only — theme storage moved to one-key-per-theme (themeStore.ts);
// the same-named localStorage key is the LEGACY array, migrated then removed.
const THEMES_KEY = 'nexow-appearance-themes'
// The saved theme currently being edited. Ephemeral (not persisted): it's
// re-seeded from `activePreset` on load, so we don't add a stored key/migration.
const EDITING_KEY = 'nexow-appearance-editing'
const STYLE_ID = 'nexow-appearance'

/** Compare two prefs by *look* only. A theme is a look, not a mode or a
 *  selection, so `mode` and `activePreset` are normalised out before comparing.
 *  Mirrors the JSON-compare idiom used by `isDefault`. */
export function sameLook(a: AppearancePrefs, b: AppearancePrefs): boolean {
  const strip = (p: AppearancePrefs) => JSON.stringify({ ...p, mode: 'system', activePreset: null })
  return strip(a) === strip(b)
}

/** Normalise a snapshot for persistence: sanitize + strip the non-look fields
 *  (`mode`, `activePreset`) — the stored form of exactly what `sameLook`
 *  compares. Used everywhere a look is written down: theme save / export /
 *  publish / install and the profile-theme snapshot. */
export function canonicalLook(p: unknown): AppearancePrefs {
  const next = sanitizePrefs(migratePrefs(p))
  next.mode = 'system'
  next.activePreset = null
  return next
}

// The apply layer is intentionally a once-per-app-lifetime singleton, gated by the
// same `import.meta.client && !_initialized` convention used across the composable
// family (useConnectionDirect, useWorkspaceRail, useToolbar, useApiKey,
// useShortcutConfig, useHeaderChrome, useSync). It wires a FIXED set of watchers
// that live for the app's lifetime by design — not a growing leak. The stop-handles
// + timer are captured below so that lifetime is explicit and tearable via
// __resetAppearanceApplyLayer() (for tests, and any future multi-root/SSR-readiness
// work); normal single-SPA operation never resets it.
let _initialized = false
const _stops: Array<() => void> = []
let _persistTimer: ReturnType<typeof setTimeout> | null = null

/** Tear down the boot-time apply layer: stop the watchers, clear the pending
 *  persist timer, remove the injected <style>, and let the wiring re-init on the
 *  next useAppearance() call. Contained teardown for the module-level singleton;
 *  not used in normal operation. */
export function __resetAppearanceApplyLayer() {
  for (const stop of _stops.splice(0)) stop()
  if (_persistTimer) {
    clearTimeout(_persistTimer)
    _persistTimer = null
  }
  if (import.meta.client) {
    document.getElementById(STYLE_ID)?.remove()
    document.documentElement.classList.remove('nexow-gradient-accent', 'nexow-rgb-accent')
    delete document.documentElement.dataset.nexowGradient
  }
  _initialized = false
}

// ---- apply layer -----------------------------------------------------------

// Named accent + neutral palettes are applied via Nuxt UI's reactive runtime
// config (appConfig.ui.colors) — the supported path that regenerates the
// --ui-color-* ramps correctly. The CSS we inject here is ONLY the things that
// config can't express: a custom-hex accent ramp (self-contained oklch, no
// dependency on Tailwind's --color-* vars), per-mode surface overrides, and the
// global structural tokens. Anything left at its default emits nothing, so the
// out-of-the-box theme is byte-for-byte the previous look.

function emitThemed(t: ThemeDef): string[] {
  const out: string[] = []
  if (t.accent.type === 'custom') {
    const ramp = rampFromHex(t.accent.hex)
    for (const s of SHADES) out.push(`--ui-color-primary-${s}:${ramp[s]};`)
  }
  // Named and hand-built gradients emit identically — only where the stops came
  // from differs, and that's already resolved by accentGradientDef.
  const gradient = accentGradientDef(t.accent)
  if (gradient) {
    const ramp = rampFromGradient(gradient.from, gradient.to)
    for (const s of SHADES) out.push(`--ui-color-primary-${s}:${ramp[s]};`)
    out.push(`--nexow-accent-gradient:${gradientAccentCss(gradient)};`)
    out.push(`--nexow-accent-from:${gradient.from};`)
    out.push(`--nexow-accent-secondary:${gradient.to};`)
  }
  if (t.neutralCustom) {
    const ramp = neutralRampFromHex(t.neutralCustom)
    for (const s of SHADES) out.push(`--ui-color-neutral-${s}:${ramp[s]};`)
  }
  const sf = t.surfaces
  if (sf.bg) out.push(`--ui-bg:${sf.bg};`)
  if (sf.elevated) out.push(`--ui-bg-elevated:${sf.elevated};`)
  if (sf.border) out.push(`--ui-border:${sf.border};`)
  // Text by role → Nuxt UI's text scale, so an override actually reaches titles
  // (highlighted) and secondary text (muted/dimmed), not just the body rung.
  const tx = t.text
  if (tx.heading) out.push(`--ui-text-highlighted:${tx.heading};`)
  if (tx.body) out.push(`--ui-text:${tx.body};--ui-text-toned:${tx.body};`)
  if (tx.muted) out.push(`--ui-text-muted:${tx.muted};--ui-text-dimmed:${tx.muted};`)
  // Domain tokens with a single canonical consumer (main.css routes these through
  // var(--nexow-*, <default>) fallbacks, so emitting only-when-set is enough):
  // every registry field that declares a cssVar.
  for (const [d, fields] of Object.entries(THEME_COLOR_DOMAINS) as [ColorDomainKey, Record<string, ThemeDomainField>][]) {
    // The groups are interfaces (no index signature), hence the unknown hop.
    const group = t[d] as unknown as Record<string, string | null>
    for (const [k, f] of Object.entries(fields)) {
      if (f.cssVar && group[k]) out.push(`${f.cssVar}:${group[k]};`)
    }
  }
  return out
}

/** Domain overrides that need their own SELECTOR (no single canonical default to
 *  fall back through): side panels re-scope the ui vars on the panel roots, the
 *  panel title bar / modal overlay / toast text get direct rules. Emitted only
 *  when set, so custom per-instance styling (e.g. a modal's own overlay class)
 *  stays untouched on the default theme. */
function emitDomainRules(t: ThemeDef): string[] {
  const blocks: string[] = []
  const pn = t.panels
  const panelDecls: string[] = []
  if (pn.bg) panelDecls.push(`--ui-bg:${pn.bg};`)
  if (pn.border) panelDecls.push(`--ui-border:${pn.border};`)
  if (panelDecls.length) blocks.push(`html:root .chrome-panel-stack>aside{${panelDecls.join('')}}`)
  if (pn.header) {
    blocks.push(`html:root .chrome-panel-stack .chrome-panel-header,html:root .chrome-panel-stack .chrome-panel-subheader{background-color:${pn.header};}`)
  }
  if (t.modal.overlay) blocks.push(`html:root .nexow-modal-overlay{background-color:${t.modal.overlay};}`)
  if (t.toast.text) {
    blocks.push(`html:root .nexow-toast-root{--ui-text-highlighted:${t.toast.text};--ui-text:${t.toast.text};--ui-text-toned:${t.toast.text};--ui-text-muted:${t.toast.text};--ui-text-dimmed:${t.toast.text};}`)
  }
  return blocks
}

function emitGlobals(p: AppearancePrefs): string[] {
  const out: string[] = []
  if (p.radius !== 'md') out.push(`--ui-radius:${RADII[p.radius]};`)
  if (p.widgetRadius !== 'lg') out.push(`--nexow-widget-radius:${WIDGET_RADII[p.widgetRadius]};`)
  if (p.density !== 'comfortable') out.push(`font-size:${DENSITIES[p.density]};`)
  if (p.letterSpacing !== 'normal') out.push(`letter-spacing:${LETTER_SPACINGS[p.letterSpacing]};`)
  // Shadow depth: one multiplier every floating surface folds into its own alpha
  // (main.css). Emitting the number rather than the shadows keeps each surface's
  // shape its own business.
  if (p.elevation !== 'raised') out.push(`--nexow-elevation:${ELEVATIONS[p.elevation]};`)
  if (p.glass !== 'medium') {
    const g = GLASS_LEVELS[p.glass]
    out.push(`--nexow-glass-blur:${g.blur}px;--nexow-glass-tint:${g.tint}%;`)
  }
  // The canvas pattern's cell size. The pattern itself is a class on the canvas
  // element (main.css `.canvas-pattern--*`) — only the scale is a token, so a
  // pattern swap never has to regenerate CSS.
  if (p.canvasPatternScale !== 'md') out.push(`--nexow-canvas-cell:${CANVAS_PATTERN_SCALES[p.canvasPatternScale]}px;`)
  if (p.canvasVignette !== 'off') out.push(`--nexow-vignette:${CANVAS_VIGNETTES[p.canvasVignette]};`)
  // Aurora tuning: strengths land as ready-made color-mix percentages and paces
  // as durations, so the CSS never has to do arithmetic on a bare multiplier.
  if (p.auroraMotion !== 'balanced') {
    const m = AURORA_MOTIONS[p.auroraMotion]
    const pct = (base: number) => `${Math.round(Math.min(base * m.strength, 92))}%`
    out.push(`--nexow-aurora-a:${pct(42)};--nexow-aurora-b:${pct(34)};`)
    out.push(`--nexow-aurora-pace-a:${Math.round(44 * m.pace)}s;--nexow-aurora-pace-b:${Math.round(58 * m.pace)}s;`)
    out.push(`--nexow-aurora-blur:${m.blur}px;`)
  }
  if (p.fonts.sans !== 'default') out.push(`--font-sans:${SANS_FONTS[p.fonts.sans]?.stack ?? SANS_FONTS.default!.stack};`)
  if (p.fonts.mono !== 'default') out.push(`--font-mono:${MONO_FONTS[p.fonts.mono]?.stack ?? MONO_FONTS.default!.stack};`)
  return out
}

/** Structural overrides that need their own SELECTOR — the widget shell and the
 *  panel stack. Like emitDomainRules these are emitted only when the pref moves
 *  off its default, so the shipped look stays byte-for-byte what it was. */
function emitStructuralRules(p: AppearancePrefs): string[] {
  const blocks: string[] = []

  // Widget shell. `default` is the component's own classes (bg-elevated/70 +
  // backdrop-blur-sm); the others re-paint it at (0,1,1) so they win.
  if (p.widgetSurface === 'solid') {
    blocks.push('html:root .widget-shell{background-color:var(--ui-bg-elevated);backdrop-filter:none;-webkit-backdrop-filter:none;}')
  } else if (p.widgetSurface === 'glass') {
    blocks.push('html:root .widget-shell{background-color:color-mix(in oklch,var(--ui-bg-elevated) 45%,transparent);backdrop-filter:blur(18px) saturate(180%);-webkit-backdrop-filter:blur(18px) saturate(180%);}')
  } else if (p.widgetSurface === 'outline') {
    blocks.push('html:root .widget-shell{background-color:transparent;backdrop-filter:none;-webkit-backdrop-filter:none;border-color:var(--ui-border-accented);}')
  }

  // Hover. `none` also kills the shipped `hover:shadow-md`, hence the !important
  // on a utility that would otherwise tie on specificity.
  if (p.widgetHover === 'none') {
    blocks.push('html:root .widget-shell{transition:none;}html:root .widget-shell:hover{box-shadow:none!important;transform:none;}')
  } else if (p.widgetHover === 'lift') {
    blocks.push('html:root .widget-shell{transition:transform .18s ease,box-shadow .18s ease;}html:root .widget-shell:hover{transform:translateY(-3px);box-shadow:0 18px 34px -18px rgb(0 0 0 / calc(0.45 * var(--nexow-elevation,1)));}')
  } else if (p.widgetHover === 'glow') {
    blocks.push('html:root .widget-shell{transition:box-shadow .22s ease,border-color .22s ease;}html:root .widget-shell:hover{border-color:color-mix(in oklch,var(--ui-primary) 55%,transparent);box-shadow:0 0 0 1px color-mix(in oklch,var(--ui-primary) 35%,transparent),0 14px 40px -16px color-mix(in oklch,var(--ui-primary) 70%,transparent);}')
  }

  // Frosted panels: the aside is opaque by default, so glass has to introduce the
  // translucency as well as the blur.
  if (p.panelGlass !== 'off') {
    const g = PANEL_GLASS[p.panelGlass]
    blocks.push(`html:root .chrome-panel-stack>aside{background-color:color-mix(in oklch,var(--ui-bg) ${g.tint}%,transparent);backdrop-filter:blur(${g.blur}px) saturate(170%);-webkit-backdrop-filter:blur(${g.blur}px) saturate(170%);}`)
  }
  if (p.panelGlow) {
    blocks.push('html:root .chrome-panel-stack>aside{box-shadow:0 0 42px -12px color-mix(in oklch,var(--ui-primary) 45%,transparent),inset 1px 0 0 color-mix(in oklch,var(--ui-primary) 22%,transparent);}')
  }
  // The panels' left edge in the accent rather than the neutral border. Full
  // --ui-primary on purpose: it's the same stroke the chrome accent rule uses, so
  // the rule and the panel edges it meets read as one line. Beats the panels' own
  // `border-default` on specificity (0,1,2) without !important.
  if (p.panelAccentBorder) {
    blocks.push('html:root .chrome-panel-stack>aside{border-left-color:var(--ui-primary);}')
  }
  // That same edge, lit. The border draws the line (in the accent, so this also
  // covers panelAccentBorder when both are on) and a pseudo-element carries the
  // halo plus the comet, which a border alone can't do. Scoped to `.border-l` —
  // the class the panels add only while OPEN — because a closed panel is 0px wide
  // and has no edge for a light to sit on. The pseudo stays inside the panel's
  // `overflow-hidden` clip box, hence a column bleeding inward rather than a
  // box-shadow: an outward glow is panelGlow's job, and would be cut in half here.
  // z-index 5 puts the light over the panel's content but under the resize grip
  // (z-10), so the grip never disappears into it.
  if (p.panelEdgeBeam) {
    blocks.push('html:root .chrome-panel-stack>aside.border-l{border-left-color:var(--ui-primary);}')
    blocks.push(`html:root .chrome-panel-stack>aside.border-l::before{content:"";position:absolute;z-index:5;top:0;bottom:0;left:0;width:${PANEL_BEAM.width};pointer-events:none;--nexow-panel-beam-from:${PANEL_BEAM.from};--nexow-panel-beam-to:${PANEL_BEAM.to};background-image:radial-gradient(7px 50% at 0 50%,color-mix(in oklch,var(--ui-primary) 30%,white),color-mix(in oklch,var(--ui-primary) 55%,transparent) 42%,transparent 100%),linear-gradient(to right,color-mix(in oklch,var(--ui-primary) 20%,transparent),transparent 5px);background-repeat:no-repeat;background-size:100% ${PANEL_BEAM.head},100% 100%;background-position:0 var(--nexow-panel-beam-from),0 0;animation:nexow-panel-beam ${PANEL_BEAM.cycle} linear infinite;}`)
    blocks.push('@media (prefers-reduced-motion:reduce){html:root .chrome-panel-stack>aside.border-l::before{animation:none;}}')
  }
  return blocks
}

/** Paint primary UI surfaces with the literal gradient when a gradient accent is
 *  active. Solid buttons/tabs use the gradient fill; soft/subtle variants get a
 *  stronger gradient wash and ring. */
function emitGradientAccentRules(): string {
  return `html.nexow-gradient-accent .text-inverted.bg-primary:not(:disabled):not([aria-disabled=true]){background-color:transparent!important;background-image:var(--nexow-accent-gradient)!important;background-size:120% 100%;background-position:center;}
html.nexow-gradient-accent .text-inverted.bg-primary:hover:not(:disabled):not([aria-disabled=true]){filter:brightness(1.1) saturate(1.08);}
html.nexow-gradient-accent .text-primary[class*=bg-primary\\/]{position:relative;isolation:isolate;background-color:transparent!important;background-image:none!important;}
html.nexow-gradient-accent .text-primary[class*=bg-primary\\/]::before{content:"";position:absolute;inset:0;border-radius:inherit;background:var(--nexow-accent-gradient);opacity:.34;z-index:-1;pointer-events:none;}
html.nexow-gradient-accent .text-primary[class*=ring-primary]{--tw-ring-color:color-mix(in oklch,var(--nexow-accent-from) 72%,var(--nexow-accent-secondary) 28%)!important;}
html.nexow-gradient-accent [class^="border-primary"],html.nexow-gradient-accent [class*=" border-primary"]{border-color:color-mix(in oklch,var(--nexow-accent-from) 68%,var(--nexow-accent-secondary) 32%)!important;}
html.nexow-gradient-accent .text-primary:not(.text-inverted){color:color-mix(in oklch,var(--nexow-accent-from) 58%,var(--nexow-accent-secondary) 42%)!important;}
html.nexow-gradient-accent .bg-primary:not(.text-inverted){background-color:color-mix(in oklch,var(--nexow-accent-from) 28%,transparent)!important;background-image:var(--nexow-accent-gradient)!important;background-blend-mode:multiply;background-size:140% 100%;}`
}

function syncGradientAccentClass(accent: Accent) {
  if (!import.meta.client) return
  const el = document.documentElement
  if (accent.type === 'gradient' || accent.type === 'customGradient') {
    el.classList.add('nexow-gradient-accent')
    el.dataset.nexowGradient = accent.type === 'gradient' ? accent.name : 'custom'
  } else {
    el.classList.remove('nexow-gradient-accent')
    delete el.dataset.nexowGradient
  }
}

function syncRgbAccentClass(on: boolean) {
  if (!import.meta.client) return
  const el = document.documentElement
  el.classList.toggle('nexow-rgb-accent', on)
  // The RGB sweep paints through the same gradient chrome the named/custom
  // accents use, so the buttons and rings travel with the hue.
  if (on) el.classList.add('nexow-gradient-accent')
}

/** Hue-parameterised primary ramp + a three-stop rainbow that rides the same
 *  animated `--nexow-rgb-hue`. Emitted only while RGB mode is on. */
function emitRgbRampDecls(): string[] {
  const ramp = rgbHueRamp()
  const out: string[] = []
  for (const s of SHADES) out.push(`--ui-color-primary-${s}:${ramp[s]};`)
  const from = ramp[400]
  const mid = ramp[500].replace('var(--nexow-rgb-hue)', 'calc(var(--nexow-rgb-hue) + 60)')
  const to = ramp[600].replace('var(--nexow-rgb-hue)', 'calc(var(--nexow-rgb-hue) + 120)')
  out.push(`--nexow-accent-from:${from};`)
  out.push(`--nexow-accent-secondary:${to};`)
  out.push(`--nexow-accent-gradient:linear-gradient(135deg,${from} 0%,${mid} 38%,${to} 100%);`)
  return out
}

/** Hue the sweep starts on — the current accent, so flipping the switch does
 *  not jump to red. The animation then walks a full +360° from there. */
function rgbStartHue(accent: Accent): number {
  return hexToChromaHue(resolveAccentHex(accent)).h
}

function emitRgbAccentRules(fromHue: number): string {
  const start = Math.round(fromHue * 100) / 100
  return `@property --nexow-rgb-hue{syntax:"<number>";inherits:true;initial-value:${start};}
@keyframes nexow-rgb-hue{to{--nexow-rgb-hue:${start + 360};}}
html.nexow-rgb-accent{animation:nexow-rgb-hue ${RGB_CYCLE} linear infinite;}
@media (prefers-reduced-motion:reduce){html.nexow-rgb-accent{animation:none;}}`
}

/** CSS for the *currently active* theme. We only ever render the active mode's
 *  overrides; `html:root` / `html.dark` carry specificity (0,1,1) so they beat
 *  Nuxt UI's own `:root{}` / `.dark{}` regardless of injection order. */
export function buildAppearanceCss(p: AppearancePrefs, activeKey: 'light' | 'dark'): string {
  const globals = emitGlobals(p)
  const t = p.themes[activeKey]
  const themed = emitThemed(t)
  if (p.rgbMode) themed.push(...emitRgbRampDecls())
  // Dark mode already derives --ui-bg from the neutral ramp (neutral-900), so the
  // Neutral choice shows there. Light mode pins --ui-bg to white, which makes a
  // non-default neutral look like it does nothing — derive the page background
  // from the chosen neutral (its lightest shade) so Neutral applies in light too.
  // Skipped at the default (`zinc`) to keep the out-of-the-box light bg pure
  // white, and skipped when an explicit Surfaces → Background is set.
  if (activeKey === 'light' && (t.neutralCustom || t.neutral !== DEFAULT_NEUTRAL) && !t.surfaces.bg) {
    themed.push('--ui-bg:var(--ui-color-neutral-50);')
  }
  const blocks: string[] = []
  const rootDecls = activeKey === 'light' ? [...globals, ...themed] : globals
  if (rootDecls.length) blocks.push(`html:root{${rootDecls.join('')}}`)
  if (activeKey === 'dark' && themed.length) blocks.push(`html.dark{${themed.join('')}}`)
  // Domain rules carry their own selectors; only the active mode's are rendered,
  // so the whole set swaps on a mode flip like everything else here.
  blocks.push(...emitDomainRules(t))
  blocks.push(...emitStructuralRules(p))
  if (p.rgbMode || accentGradientDef(t.accent)) blocks.push(emitGradientAccentRules())
  if (p.rgbMode) blocks.push(emitRgbAccentRules(rgbStartHue(t.accent)))
  return blocks.join('\n')
}

function applyCss(p: AppearancePrefs, activeKey: 'light' | 'dark') {
  if (!import.meta.client) return
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = buildAppearanceCss(p, activeKey)
  syncGradientAccentClass(p.themes[activeKey].accent)
  syncRgbAccentClass(p.rgbMode)
  // The OS chrome of an installed PWA tracks the page surface this just painted.
  // Driven from here rather than its own watcher so it can never read a stale
  // color: the stylesheet is in the document by the time it samples --ui-bg.
  syncBrowserThemeColor(activeKey)
}

// ---- composable ------------------------------------------------------------

/** The shared appearance prefs state ALONE — no color-mode / appConfig / apply
 *  machinery. For consumers outside the appearance system that only read a
 *  pref (e.g. useDashboards reads minWidgetWidth for reflow-aware placement);
 *  the full useAppearance() (called by the app chrome) owns hydration. */
export function useAppearancePrefs() {
  return useState<AppearancePrefs>(STORAGE_KEY, defaultAppearance)
}

export function useAppearance() {
  const prefs = useAppearancePrefs()
  const userThemes = useState<UserTheme[]>(THEMES_KEY, () => [])
  // Which saved theme is being edited (drives the "unsaved changes" affordance).
  // Unlike `activePreset` it survives `touched()`, so we never lose track of the
  // theme mid-edit.
  const editingThemeId = useState<string | null>(EDITING_KEY, () => null)
  const colorMode = useColorMode()
  const appConfig = useAppConfig()

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) prefs.value = sanitizePrefs(migratePrefs(JSON.parse(saved)))
    }
    catch (err) { console.warn('[nexow] saved appearance was unreadable; using defaults', err) }
    // Named themes: split any legacy array into per-theme keys, then hydrate.
    // The retired nexow-themes IndexedDB migrates asynchronously — fold its
    // records in after boot and rehydrate if anything was added.
    migrateLegacyArray()
    userThemes.value = listStoredThemes()
    void migrateFromIndexedDb().then((added) => {
      if (added > 0) userThemes.value = listStoredThemes()
    })

    // Re-associate the edited theme after a reload: if a saved theme is applied
    // cleanly (activePreset points at it), resume editing it. Unsaved edits (where
    // activePreset was nulled) resurface as "Custom" — the look is preserved.
    if (prefs.value.activePreset && userThemes.value.some(t => t.id === prefs.value.activePreset)) {
      editingThemeId.value = prefs.value.activePreset
    }

    // Apply the theme immediately (during setup, before paint) and on every
    // change. Color-mode is handled separately below — not here — so that
    // simply *reading* saved prefs never writes colorMode.preference at boot.
    _stops.push(watchEffect(() => {
      const override = profilePageThemeOverride.value
      const p = override !== undefined
        ? profileSurfacePrefs(resolveProfileThemePrefs(override))
        : gatePremiumPrefs(prefs.value, premiumTier.value)
      const key: 'light' | 'dark' = colorMode.value === 'dark' ? 'dark' : 'light'
      const t = p.themes[key]
      // Named accent + neutral → Nuxt UI runtime config (regenerates --ui-color-*
      // ramps the supported way). A custom-hex accent keeps a stable palette base
      // here and is layered on top by applyCss.
      const cfg = appConfig as unknown as { ui?: { colors?: Record<string, string> } }
      const cfgColors = ((cfg.ui ??= {}).colors ??= {})
      cfgColors.primary = t.accent.type === 'palette' ? t.accent.name : defaultAccentPalette(key)
      cfgColors.neutral = t.neutral
      applyCss(p, key)
    }))

    // Push mode → colorMode on change only (no `immediate`): on reload colorMode
    // restores its own persisted preference, and writing it during setup throws
    // under happy-dom. This catches preset/import which reassign prefs wholesale;
    // explicit toggles go through setMode which also writes colorMode directly.
    _stops.push(watch(() => prefs.value.mode, (m) => { colorMode.preference = m }))

    // Persist on change, debounced: a color-picker drag mutates prefs on every
    // frame and there's no need to hit localStorage for each intermediate value.
    _stops.push(watch(prefs, () => {
      if (_persistTimer) clearTimeout(_persistTimer)
      _persistTimer = setTimeout(() => {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs.value)) }
        catch {}
      }, 200)
    }, { deep: true }))
  }

  // What the app should actually RENDER: the saved prefs with any premium field
  // the account isn't entitled to folded back to its free default. Chrome that
  // paints from a pref (the header brand, the canvas backdrop) reads this; the
  // theme EDITOR reads raw `prefs` so a lapsed subscriber still sees their real
  // saved choices (shown locked) rather than silently-rewritten ones.
  const effectivePrefs = computed(() => gatePremiumPrefs(prefs.value, premiumTier.value))

  // The theme the user is currently looking at (and therefore editing). When the
  // mode is `system` we resolve via the live color-mode value.
  const activeKey = computed<'light' | 'dark'>(() => (colorMode.value === 'dark' ? 'dark' : 'light'))
  const activeTheme = computed(() => prefs.value.themes[activeKey.value])

  // The saved theme being edited, and whether the current look has diverged from
  // its stored snapshot (i.e. there are unsaved changes to "Save" or "Revert").
  const editingTheme = computed(() => userThemes.value.find(t => t.id === editingThemeId.value) ?? null)
  const isEditingDirty = computed(() => !!editingTheme.value && !sameLook(prefs.value, editingTheme.value.prefs))

  function setMode(mode: AppearancePrefs['mode']) {
    prefs.value.mode = mode
    prefs.value.activePreset = null
    // Write through directly so an explicit toggle flips the mode synchronously
    // (the watch above also fires, idempotently).
    colorMode.preference = mode
  }

  function toggleMode() {
    setMode(colorMode.value === 'dark' ? 'light' : 'dark')
  }

  /** Mark prefs as edited so the preset selector reads "Custom". */
  function touched() { prefs.value.activePreset = null }

  function resetSection(section: ResettableSection) {
    const d = defaultAppearance()
    const k = activeKey.value
    switch (section) {
      // App radius only — widget radius lives in the Widgets tab and resets there.
      case 'radius': prefs.value.radius = d.radius; break
      case 'minWidgetWidth': prefs.value.minWidgetWidth = d.minWidgetWidth; break
      case 'density': prefs.value.density = d.density; break
      case 'logo': prefs.value.logo = d.logo; break
      case 'letterSpacing': prefs.value.letterSpacing = d.letterSpacing; break
      case 'elevation': prefs.value.elevation = d.elevation; break
      case 'glass': prefs.value.glass = d.glass; break
      case 'profileGlow': prefs.value.profileGlow = d.profileGlow; break
      case 'panelSurface':
        prefs.value.panelGlass = d.panelGlass
        prefs.value.panelGlow = d.panelGlow
        prefs.value.panelAccentBorder = d.panelAccentBorder
        prefs.value.panelEdgeBeam = d.panelEdgeBeam
        break
      case 'canvasPattern':
        prefs.value.canvasPattern = d.canvasPattern
        prefs.value.canvasPatternScale = d.canvasPatternScale
        prefs.value.canvasAurora = d.canvasAurora
        prefs.value.auroraMotion = d.auroraMotion
        prefs.value.canvasVignette = d.canvasVignette
        break
      case 'splashLoader':
        prefs.value.splashLoader = d.splashLoader
        prefs.value.splashLoaderColors = d.splashLoaderColors
        prefs.value.splashAvatar = d.splashAvatar
        break
      case 'fonts': prefs.value.fonts = d.fonts; break
      case 'accent': prefs.value.themes[k].accent = d.themes[k].accent; break
      case 'neutral':
        prefs.value.themes[k].neutral = d.themes[k].neutral
        prefs.value.themes[k].neutralCustom = d.themes[k].neutralCustom
        break
      default:
        // Every color domain resets generically to all-null ("Auto") from the
        // registry; Widgets also owns the widget radius.
        (prefs.value.themes[k] as Record<ColorDomainKey, ThemeDef[ColorDomainKey]>)[section] = emptyDomain(section)
        if (section === 'widgets') {
          prefs.value.widgetRadius = d.widgetRadius
          prefs.value.widgetSurface = d.widgetSurface
          prefs.value.widgetHover = d.widgetHover
        }
    }
    touched()
  }

  function resetAll() {
    prefs.value = defaultAppearance()
    editingThemeId.value = null
  }

  const isDefault = computed(() => JSON.stringify(prefs.value) === JSON.stringify(defaultAppearance()))

  // ---- saved (named) themes --------------------------------------------------

  /** Apply a saved theme's look while keeping the current light/dark mode — a
   *  theme defines appearance, not which mode is shown. Marks it as the theme
   *  under edit so subsequent tweaks surface a "Save changes" affordance. */
  function applyUserTheme(id: string) {
    const t = userThemes.value.find(x => x.id === id)
    if (!t) return
    const next = sanitizePrefs(t.prefs)
    next.mode = prefs.value.mode
    next.activePreset = t.id
    prefs.value = next
    editingThemeId.value = t.id
  }
  /** Save `source` under `name` as a new theme and return it — or null once the
   *  theme cap (MAX_THEMES) is reached, so callers surface the limit. */
  function addUserTheme(name: string, source: AppearancePrefs): UserTheme | null {
    if (userThemes.value.length >= MAX_THEMES) return null
    const now = Date.now()
    const t: UserTheme = {
      id: `user:${crypto.randomUUID()}`,
      name,
      description: null,
      isShared: false,
      createdAt: now,
      updatedAt: now,
      prefs: canonicalLook(source)
    }
    putStoredTheme(t)
    userThemes.value = [t, ...userThemes.value]
    return t
  }
  /** Overwrite a saved theme's snapshot with `source` (keeps id + metadata), then
   *  mark it clean again — the "Save changes" action for the theme under edit. */
  function updateUserTheme(id: string, source: AppearancePrefs) {
    const snap = canonicalLook(source)
    let updated: UserTheme | null = null
    userThemes.value = userThemes.value.map((t) => {
      if (t.id !== id) return t
      updated = { ...t, prefs: snap, updatedAt: Date.now() }
      return updated
    })
    if (updated) putStoredTheme(updated)
    prefs.value.activePreset = id
    editingThemeId.value = id
  }
  /** Update a theme's metadata (name / description / shared flag) in place. */
  function patchUserTheme(id: string, patch: Partial<Pick<UserTheme, 'name' | 'description' | 'isShared'>>) {
    let updated: UserTheme | null = null
    userThemes.value = userThemes.value.map((t) => {
      if (t.id !== id) return t
      updated = { ...t, ...patch, updatedAt: Date.now() }
      return updated
    })
    if (updated) putStoredTheme(updated)
  }
  function renameUserTheme(id: string, name: string) {
    patchUserTheme(id, { name })
  }
  /** Copy an existing saved theme under a new name (preset forking is handled by
   *  the caller, which resolves the preset to prefs and calls addUserTheme).
   *  Returns null when the theme cap is reached. */
  function duplicateUserTheme(id: string, name: string): UserTheme | null {
    const t = userThemes.value.find(x => x.id === id)
    if (!t) return null
    const dup = addUserTheme(name, t.prefs)
    if (dup && t.description) patchUserTheme(dup.id, { description: t.description })
    return dup
  }
  /** Discard unsaved edits to the theme under edit, restoring its snapshot. */
  function revertActiveTheme() {
    if (editingTheme.value) applyUserTheme(editingTheme.value.id)
  }
  function deleteUserTheme(id: string) {
    removeStoredTheme(id)
    userThemes.value = userThemes.value.filter(t => t.id !== id)
    if (prefs.value.activePreset === id) prefs.value.activePreset = null
    if (editingThemeId.value === id) editingThemeId.value = null
  }

  /** Re-read appearance prefs from localStorage after an account switch. */
  function reloadPrefsFromStorage() {
    if (!import.meta.client) return
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) prefs.value = sanitizePrefs(migratePrefs(JSON.parse(saved)))
      else prefs.value = defaultAppearance()
    } catch (err) {
      console.warn('[nexow] saved appearance was unreadable; using defaults', err)
      prefs.value = defaultAppearance()
    }
    // Named themes: a restored bundle may have brought back the legacy array key
    // (old backups) — split it again before hydrating from the per-theme keys.
    migrateLegacyArray()
    userThemes.value = listStoredThemes()
    if (prefs.value.activePreset && userThemes.value.some(t => t.id === prefs.value.activePreset)) {
      editingThemeId.value = prefs.value.activePreset
    } else {
      editingThemeId.value = null
    }
  }

  return {
    prefs, effectivePrefs, activeKey, activeTheme,
    setMode, toggleMode, touched,
    resetSection, resetAll, isDefault,
    userThemes, editingThemeId, editingTheme, isEditingDirty,
    applyUserTheme, addUserTheme, updateUserTheme, patchUserTheme, renameUserTheme,
    duplicateUserTheme, revertActiveTheme, deleteUserTheme,
    reloadPrefsFromStorage
  }
}
