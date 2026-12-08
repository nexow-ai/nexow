// Appearance prefs as data: the option tables, the prefs and theme shapes, their
// defaults, and the merge / sanitize / compare functions. Pure — the state and the
// apply layer live in composables/settings/useAppearance.ts, which re-exports all of this.

import { isHex } from '~/utils/appearance/colorRamp'
import { meetsTier, type AppearanceTier } from '~/billing/entitlements'
import { COLOR_DOMAIN_KEYS, domainFieldKeys, emptyDomain, type ColorDomainKey } from '~/themes/domains'
import { FEATURE_TIER, CANVAS_PATTERN_TIER, SPLASH_LOADER_TIER, ELEVATION_TIER, WIDGET_SURFACE_TIER, WIDGET_HOVER_TIER, PANEL_GLASS_TIER, AURORA_MOTION_TIER } from '~/themes/tiers'
import { PALETTE_HEX, GRADIENT_ACCENT_DEFS, accentGradientDef, resolveAccentHex } from '~/utils/appearance/accent'
import { isSafeAvatarUrl } from '~/utils/appearance/splashAvatar'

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
// (favicon.png), or nothing. An Elite `brandLogo` replaces either mark.
export const LOGOS = { full: 'Full', short: 'Icon', none: 'None' } as const
export type LogoMode = keyof typeof LOGOS

// Chrome layout: which edge the header (screens bar) sits on and which way it reads
// — each per device class, since a phone's thumb wants the bar at the bottom — and
// which side the workspace rail docks to (desktop only: phones have no rail).
// Applied in JS (useChromeLayout), not CSS, so nothing is emitted for them.
export const HEADER_POSITIONS = { top: 'Top', bottom: 'Bottom' } as const
export type HeaderPositionKey = keyof typeof HEADER_POSITIONS
export const HEADER_DIRECTIONS = { ltr: 'LTR', rtl: 'RTL' } as const
export type HeaderDirectionKey = keyof typeof HEADER_DIRECTIONS
export const RAIL_SIDES = { left: 'Left', right: 'Right' } as const
export type RailSideKey = keyof typeof RAIL_SIDES
// Which list rides the header: the screens (default) or the workspaces, with the
// other one moving to the rail. Desktop only, like the rail side.
export const HEADER_TABS = { screens: 'Screens', workspaces: 'Workspaces' } as const
export type HeaderTabsKey = keyof typeof HEADER_TABS

// In-app loading placeholders (every USkeleton and the custom ghosts tagged
// `nexow-skeleton`): pulsing, or held still.
export const SKELETON_MOTIONS = { animated: 'animated', static: 'static' } as const
export type SkeletonMotionKey = keyof typeof SKELETON_MOTIONS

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
export const PANEL_BEAM = { width: '12px', head: '34%', from: '-60%', to: '170%', cycle: '6s' } as const
/** One full trip around the hue wheel. Long on purpose: the switch is meant
 *  to ease from colour to colour, not flash through them. */
export const RGB_CYCLE = '36s'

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

export function isPremiumCanvasPattern(v: CanvasPatternKey): boolean { return CANVAS_PATTERN_TIER[v] !== 'free' }
export function isPremiumSplashLoader(v: SplashLoaderKey): boolean { return SPLASH_LOADER_TIER[v] !== 'free' }

/** The tier `p` needs to render exactly as authored — 'free' when nothing in it
 *  is gated. Drives the "this theme needs Supporter" hint on a locked theme. */
export function requiredTier(p: AppearancePrefs): AppearanceTier {
  let need: AppearanceTier = 'free'
  const raise = (t: AppearanceTier) => { if (!meetsTier(need, t)) need = t }
  raise(CANVAS_PATTERN_TIER[p.canvasPattern])
  raise(SPLASH_LOADER_TIER[p.splashLoader])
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
  if (p.brandLogo) raise(FEATURE_TIER.brandLogo)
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
    elevation: gateEnum(p.elevation, ELEVATION_TIER, tier, d.elevation),
    widgetSurface: gateEnum(p.widgetSurface, WIDGET_SURFACE_TIER, tier, d.widgetSurface),
    widgetHover: gateEnum(p.widgetHover, WIDGET_HOVER_TIER, tier, d.widgetHover),
    panelGlass: gateEnum(p.panelGlass, PANEL_GLASS_TIER, tier, d.panelGlass),
    panelGlow: p.panelGlow && meetsTier(tier, FEATURE_TIER.panelGlow),
    panelEdgeBeam: p.panelEdgeBeam && meetsTier(tier, FEATURE_TIER.panelEdgeBeam),
    profileGlow: p.profileGlow && meetsTier(tier, FEATURE_TIER.profileGlow),
    rgbMode: p.rgbMode && meetsTier(tier, FEATURE_TIER.rgbMode),
    splashAvatar: p.splashAvatar && meetsTier(tier, FEATURE_TIER.splashAvatar),
    brandLogo: meetsTier(tier, FEATURE_TIER.brandLogo) ? p.brandLogo : null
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
  /** Header edge and reading direction, per device class; rail side (desktop). */
  headerPosition: { desktop: HeaderPositionKey, mobile: HeaderPositionKey }
  headerDirection: { desktop: HeaderDirectionKey, mobile: HeaderDirectionKey }
  railSide: RailSideKey
  headerTabs: HeaderTabsKey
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
  /** Your own logo (an https image or SVG URL) in place of Nexow's across the app —
   *  header, marks, boot splash, tab icon. Elite; null = the Nexow brand. */
  brandLogo: string | null
  skeletonMotion: SkeletonMotionKey
  activePreset: string | null
}

// Named themes (a name + description + a full appearance snapshot) are modelled
// by `UserTheme` in ~/themes/contract and persisted one-localStorage-key-per-theme
// by ~/themes/themeStore, so each theme syncs as its own unit.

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
    headerPosition: { desktop: 'top', mobile: 'bottom' },
    headerDirection: { desktop: 'ltr', mobile: 'ltr' },
    railSide: 'left',
    headerTabs: 'screens',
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
    brandLogo: null,
    skeletonMotion: 'animated',
    activePreset: null
  }
}

/** These sections drive the per-section reset controls in the UI: every color
 *  domain from the registry, plus the structural / tagged-value sections. */
export type ResettableSection =
  | ColorDomainKey
  | 'accent' | 'neutral' | 'radius' | 'minWidgetWidth'
  | 'density' | 'logo' | 'splashLoader' | 'skeletonMotion' | 'fonts' | 'canvasPattern'
  | 'letterSpacing' | 'elevation' | 'glass' | 'panelSurface' | 'profileGlow'
  | 'layout'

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
  const headerPosition = isObj(o.headerPosition) ? o.headerPosition : {}
  const headerDirection = isObj(o.headerDirection) ? o.headerDirection : {}
  return {
    version: 1,
    mode: (MODES as readonly string[]).includes(String(o.mode)) ? (o.mode as AppearancePrefs['mode']) : d.mode,
    themes: { light: sanitizeTheme(themes.light, 'light'), dark: sanitizeTheme(themes.dark, 'dark') },
    radius: inEnum<RadiusKey>(o.radius, RADII, d.radius),
    widgetRadius: inEnum<WidgetRadiusKey>(o.widgetRadius, WIDGET_RADII, d.widgetRadius),
    minWidgetWidth: inEnum<MinWidgetWidthKey>(o.minWidgetWidth, MIN_WIDGET_WIDTHS, d.minWidgetWidth),
    density: inEnum<DensityKey>(o.density, DENSITIES, d.density),
    logo: inEnum<LogoMode>(o.logo, LOGOS, d.logo),
    headerPosition: {
      desktop: inEnum<HeaderPositionKey>(headerPosition.desktop, HEADER_POSITIONS, d.headerPosition.desktop),
      mobile: inEnum<HeaderPositionKey>(headerPosition.mobile, HEADER_POSITIONS, d.headerPosition.mobile)
    },
    headerDirection: {
      desktop: inEnum<HeaderDirectionKey>(headerDirection.desktop, HEADER_DIRECTIONS, d.headerDirection.desktop),
      mobile: inEnum<HeaderDirectionKey>(headerDirection.mobile, HEADER_DIRECTIONS, d.headerDirection.mobile)
    },
    railSide: inEnum<RailSideKey>(o.railSide, RAIL_SIDES, d.railSide),
    headerTabs: inEnum<HeaderTabsKey>(o.headerTabs, HEADER_TABS, d.headerTabs),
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
    brandLogo: isSafeAvatarUrl(o.brandLogo) ? o.brandLogo : null,
    skeletonMotion: inEnum<SkeletonMotionKey>(o.skeletonMotion, SKELETON_MOTIONS, d.skeletonMotion),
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
export function migratePrefs(input: unknown): unknown {
  if (!isObj(input)) return input
  const v = typeof input.version === 'number' ? input.version : 0
  // if (v < 2) { /* transform v1 -> v2 */ }
  void v
  return input
}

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
