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

import { rampFromHex, isHex, SHADES } from '~/utils/colorRamp'

export const PALETTES = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'
] as const
export type Palette = (typeof PALETTES)[number]

export const NEUTRALS = ['slate', 'gray', 'zinc', 'neutral', 'stone'] as const
export type Neutral = (typeof NEUTRALS)[number]
export const DEFAULT_NEUTRAL: Neutral = 'zinc'

export const RADII = {
  none: '0rem', sm: '0.125rem', md: '0.25rem', lg: '0.375rem', xl: '0.5rem'
} as const
export type RadiusKey = keyof typeof RADII

// Widget boxes round independently of the app chrome, on a slightly larger
// scale; 'lg' (0.75rem) matches the original rounded-xl shell.
export const WIDGET_RADII = {
  none: '0rem', sm: '0.25rem', md: '0.5rem', lg: '0.75rem', xl: '1rem'
} as const
export type WidgetRadiusKey = keyof typeof WIDGET_RADII

// Representative 500-shade hex per palette, used ONLY for the picker swatches —
// Tailwind's --color-* vars aren't exposed as standalone CSS variables here, so
// the actual theming goes through Nuxt UI's appConfig, not these values.
export const PALETTE_HEX: Record<Palette, string> = {
  red: '#ef4444', orange: '#f97316', amber: '#f59e0b', yellow: '#eab308', lime: '#84cc16',
  green: '#22c55e', emerald: '#10b981', teal: '#14b8a6', cyan: '#06b6d4', sky: '#0ea5e9',
  blue: '#3b82f6', indigo: '#6366f1', violet: '#8b5cf6', purple: '#a855f7', fuchsia: '#d946ef',
  pink: '#ec4899', rose: '#f43f5e'
}
export const NEUTRAL_HEX: Record<Neutral, string> = {
  slate: '#64748b', gray: '#6b7280', zinc: '#71717a', neutral: '#737373', stone: '#78716c'
}

// Comfortable = browser default (16px) so the out-of-the-box look is unchanged.
export const DENSITIES = {
  compact: '14px', comfortable: '16px', spacious: '18px'
} as const
export type DensityKey = keyof typeof DENSITIES

// Font families are declared as `--font-*` theme tokens in main.css so @nuxt/fonts
// detects and loads them; here we map a key to the var (with a system fallback).
export const SANS_FONTS: Record<string, { label: string; stack: string }> = {
  default: { label: 'System', stack: 'ui-sans-serif, system-ui, sans-serif' },
  inter: { label: 'Inter', stack: 'var(--font-inter)' },
  geist: { label: 'Geist', stack: 'var(--font-geist)' },
  'public-sans': { label: 'Public Sans', stack: 'var(--font-public-sans)' }
}
export const MONO_FONTS: Record<string, { label: string; stack: string }> = {
  default: { label: 'System Mono', stack: 'ui-monospace, monospace' },
  'jetbrains-mono': { label: 'JetBrains Mono', stack: 'var(--font-jetbrains-mono)' },
  'geist-mono': { label: 'Geist Mono', stack: 'var(--font-geist-mono)' }
}

export type Accent = { type: 'palette', name: Palette } | { type: 'custom', hex: string }

export interface Surfaces { bg: string | null, elevated: string | null, border: string | null, text: string | null }
export interface WidgetColors { up: string | null, down: string | null, grid: string | null, accent: string | null }

export interface ThemeDef {
  accent: Accent
  neutral: Neutral
  surfaces: Surfaces
  widgets: WidgetColors
}

export interface AppearancePrefs {
  version: 1
  mode: 'light' | 'dark' | 'system'
  themes: { light: ThemeDef, dark: ThemeDef }
  radius: RadiusKey
  widgetRadius: WidgetRadiusKey
  density: DensityKey
  fonts: { sans: string, mono: string }
  activePreset: string | null
}

function defaultTheme(): ThemeDef {
  return {
    accent: { type: 'palette', name: 'indigo' },
    neutral: DEFAULT_NEUTRAL,
    surfaces: { bg: null, elevated: null, border: null, text: null },
    widgets: { up: null, down: null, grid: null, accent: null }
  }
}

export function defaultAppearance(): AppearancePrefs {
  return {
    version: 1,
    mode: 'system',
    themes: { light: defaultTheme(), dark: defaultTheme() },
    radius: 'md',
    widgetRadius: 'lg',
    density: 'comfortable',
    fonts: { sans: 'default', mono: 'default' },
    activePreset: null
  }
}

/** These sections drive the per-section reset controls in the UI. */
export type ResettableSection = 'accent' | 'neutral' | 'surfaces' | 'radius' | 'density' | 'fonts' | 'widgets'

// Deep merge of a partial onto a full prefs object (used by presets + migrate).
function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
// Keys whose value is a tagged union (or otherwise must be swapped wholesale, not
// deep-merged): recursing would leave a stale key from the other branch behind —
// e.g. merging a custom-hex accent over a palette accent would keep the old
// `name` alongside the new `hex`, producing a malformed union.
const ATOMIC_KEYS = new Set(['accent'])
export function mergePrefs(base: AppearancePrefs, patch: unknown): AppearancePrefs {
  const out: any = structuredClone(base)
  const apply = (target: any, src: any) => {
    for (const k of Object.keys(src)) {
      if (!ATOMIC_KEYS.has(k) && isObj(src[k]) && isObj(target[k])) apply(target[k], src[k])
      else target[k] = isObj(src[k]) ? structuredClone(src[k]) : src[k]
    }
  }
  if (isObj(patch)) apply(out, patch)
  return out
}

// Clamp an arbitrary parsed object into a well-formed AppearancePrefs: every enum
// field falls back to its default when unrecognised, the accent union is rebuilt
// (rejecting an unknown palette or a non-hex custom value), and surface/widget
// colors must be non-empty strings or null. Used on localStorage load and on
// import so a stale or hand-edited blob can never inject `undefined` into the CSS
// or NaN into the ramp.
function inEnum<T extends string>(v: unknown, members: object, fallback: T): T {
  return typeof v === 'string' && v in members ? (v as T) : fallback
}
function sanitizeAccent(a: unknown): Accent {
  if (isObj(a)) {
    if (a.type === 'palette' && (PALETTES as readonly string[]).includes(a.name as string)) {
      return { type: 'palette', name: a.name as Palette }
    }
    if (a.type === 'custom' && isHex(a.hex)) return { type: 'custom', hex: a.hex.trim() }
  }
  return defaultTheme().accent
}
function sanitizeColors<K extends string>(src: unknown, keys: readonly K[]): Record<K, string | null> {
  const o = isObj(src) ? src : {}
  const out = {} as Record<K, string | null>
  for (const k of keys) out[k] = typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string) : null
  return out
}
function sanitizeTheme(t: unknown): ThemeDef {
  const o = isObj(t) ? t : {}
  return {
    accent: sanitizeAccent(o.accent),
    neutral: inEnum<Neutral>(o.neutral, NEUTRAL_HEX, DEFAULT_NEUTRAL),
    surfaces: sanitizeColors(o.surfaces, ['bg', 'elevated', 'border', 'text'] as const) as Surfaces,
    widgets: sanitizeColors(o.widgets, ['up', 'down', 'grid', 'accent'] as const) as WidgetColors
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
    themes: { light: sanitizeTheme(themes.light), dark: sanitizeTheme(themes.dark) },
    radius: inEnum<RadiusKey>(o.radius, RADII, d.radius),
    widgetRadius: inEnum<WidgetRadiusKey>(o.widgetRadius, WIDGET_RADII, d.widgetRadius),
    density: inEnum<DensityKey>(o.density, DENSITIES, d.density),
    fonts: {
      sans: inEnum(fonts.sans, SANS_FONTS, d.fonts.sans),
      mono: inEnum(fonts.mono, MONO_FONTS, d.fonts.mono)
    },
    activePreset: typeof o.activePreset === 'string' ? o.activePreset : null
  }
}

const STORAGE_KEY = 'nexow-appearance'
const STYLE_ID = 'nexow-appearance'
let _initialized = false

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
  const sf = t.surfaces
  if (sf.bg) out.push(`--ui-bg:${sf.bg};`)
  if (sf.elevated) out.push(`--ui-bg-elevated:${sf.elevated};`)
  if (sf.border) out.push(`--ui-border:${sf.border};`)
  if (sf.text) out.push(`--ui-text:${sf.text};`)
  return out
}

function emitGlobals(p: AppearancePrefs): string[] {
  const out: string[] = []
  if (p.radius !== 'md') out.push(`--ui-radius:${RADII[p.radius]};`)
  if (p.widgetRadius !== 'lg') out.push(`--nexow-widget-radius:${WIDGET_RADII[p.widgetRadius]};`)
  if (p.density !== 'comfortable') out.push(`font-size:${DENSITIES[p.density]};`)
  if (p.fonts.sans !== 'default') out.push(`--font-sans:${SANS_FONTS[p.fonts.sans]?.stack ?? SANS_FONTS.default!.stack};`)
  if (p.fonts.mono !== 'default') out.push(`--font-mono:${MONO_FONTS[p.fonts.mono]?.stack ?? MONO_FONTS.default!.stack};`)
  return out
}

/** CSS for the *currently active* theme. We only ever render the active mode's
 *  overrides; `html:root` / `html.dark` carry specificity (0,1,1) so they beat
 *  Nuxt UI's own `:root{}` / `.dark{}` regardless of injection order. */
export function buildAppearanceCss(p: AppearancePrefs, activeKey: 'light' | 'dark'): string {
  const globals = emitGlobals(p)
  const t = p.themes[activeKey]
  const themed = emitThemed(t)
  // Dark mode already derives --ui-bg from the neutral ramp (neutral-900), so the
  // Neutral choice shows there. Light mode pins --ui-bg to white, which makes a
  // non-default neutral look like it does nothing — derive the page background
  // from the chosen neutral (its lightest shade) so Neutral applies in light too.
  // Skipped at the default (`zinc`) to keep the out-of-the-box light bg pure
  // white, and skipped when an explicit Surfaces → Background is set.
  if (activeKey === 'light' && t.neutral !== DEFAULT_NEUTRAL && !t.surfaces.bg) {
    themed.push('--ui-bg:var(--ui-color-neutral-50);')
  }
  const blocks: string[] = []
  const rootDecls = activeKey === 'light' ? [...globals, ...themed] : globals
  if (rootDecls.length) blocks.push(`html:root{${rootDecls.join('')}}`)
  if (activeKey === 'dark' && themed.length) blocks.push(`html.dark{${themed.join('')}}`)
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
}

// ---- composable ------------------------------------------------------------

export function useAppearance() {
  const prefs = useState<AppearancePrefs>(STORAGE_KEY, defaultAppearance)
  const colorMode = useColorMode()
  const appConfig = useAppConfig()

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) prefs.value = sanitizePrefs(JSON.parse(saved))
    }
    catch {}

    // Apply the theme immediately (during setup, before paint) and on every
    // change. Color-mode is handled separately below — not here — so that
    // simply *reading* saved prefs never writes colorMode.preference at boot.
    watchEffect(() => {
      const p = prefs.value
      const key: 'light' | 'dark' = colorMode.value === 'dark' ? 'dark' : 'light'
      const t = p.themes[key]
      // Named accent + neutral → Nuxt UI runtime config (regenerates --ui-color-*
      // ramps the supported way). A custom-hex accent keeps a stable palette base
      // here and is layered on top by applyCss.
      const cfgColors = ((appConfig as any).ui ??= {}).colors ??= {}
      cfgColors.primary = t.accent.type === 'palette' ? t.accent.name : 'indigo'
      cfgColors.neutral = t.neutral
      applyCss(p, key)
    })

    // Push mode → colorMode on change only (no `immediate`): on reload colorMode
    // restores its own persisted preference, and writing it during setup throws
    // under happy-dom. This catches preset/import which reassign prefs wholesale;
    // explicit toggles go through setMode which also writes colorMode directly.
    watch(() => prefs.value.mode, (m) => { colorMode.preference = m })

    // Persist on change, debounced: a color-picker drag mutates prefs on every
    // frame and there's no need to hit localStorage for each intermediate value.
    let persistTimer: ReturnType<typeof setTimeout> | null = null
    watch(prefs, () => {
      if (persistTimer) clearTimeout(persistTimer)
      persistTimer = setTimeout(() => {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs.value)) }
        catch {}
      }, 200)
    }, { deep: true })
  }

  // The theme the user is currently looking at (and therefore editing). When the
  // mode is `system` we resolve via the live color-mode value.
  const activeKey = computed<'light' | 'dark'>(() => (colorMode.value === 'dark' ? 'dark' : 'light'))
  const activeTheme = computed(() => prefs.value.themes[activeKey.value])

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
      case 'radius': prefs.value.radius = d.radius; prefs.value.widgetRadius = d.widgetRadius; break
      case 'density': prefs.value.density = d.density; break
      case 'fonts': prefs.value.fonts = d.fonts; break
      case 'accent': prefs.value.themes[k].accent = d.themes[k].accent; break
      case 'neutral': prefs.value.themes[k].neutral = d.themes[k].neutral; break
      case 'surfaces': prefs.value.themes[k].surfaces = d.themes[k].surfaces; break
      case 'widgets': prefs.value.themes[k].widgets = d.themes[k].widgets; break
    }
    touched()
  }

  function resetAll() {
    prefs.value = defaultAppearance()
  }

  const isDefault = computed(() => JSON.stringify(prefs.value) === JSON.stringify(defaultAppearance()))

  return {
    prefs, activeKey, activeTheme,
    setMode, toggleMode, touched,
    resetSection, resetAll, isDefault
  }
}
