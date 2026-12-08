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
import { rampFromHex, rampFromGradient, rgbHueRamp, hexToChromaHue, neutralRampFromHex, SHADES } from '~/utils/appearance/colorRamp'
import { profilePageThemeOverride, resolveProfileThemePrefs, profileSurfacePrefs } from '~/utils/profile/theme'
import { MAX_THEMES, type UserTheme } from '~/themes/contract'
import { premiumTier } from '~/billing/premiumTier'
import { THEME_COLOR_DOMAINS, emptyDomain, type ColorDomainKey, type ThemeDomainField } from '~/themes/domains'
import { listStoredThemes, putStoredTheme, removeStoredTheme, migrateLegacyArray, migrateFromIndexedDb } from '~/themes/themeStore'
import { syncBrowserThemeColor } from '~/composables/settings/useBrowserThemeColor'
import { PALETTE_HEX, GRADIENT_ACCENT_DEFS, accentGradientDef, resolveAccentHex } from '~/utils/appearance/accent'
import {
  AURORA_MOTIONS,
  CANVAS_PATTERN_SCALES,
  CANVAS_VIGNETTES,
  DEFAULT_NEUTRAL,
  DENSITIES,
  ELEVATIONS,
  GLASS_LEVELS,
  LETTER_SPACINGS,
  MONO_FONTS,
  PANEL_BEAM,
  PANEL_GLASS,
  RADII,
  RGB_CYCLE,
  SANS_FONTS,
  WIDGET_RADII,
  canonicalLook,
  defaultAccentPalette,
  defaultAppearance,
  gatePremiumPrefs,
  gradientAccentCss,
  migratePrefs,
  sameLook,
  sanitizePrefs,
  type Accent,
  type AppearancePrefs,
  type ResettableSection,
  type ThemeDef
} from '~/utils/appearance/prefs'

export { PALETTE_HEX, GRADIENT_ACCENT_DEFS, accentGradientDef, resolveAccentHex }

// The option tables, shapes and pure prefs functions (see utils/appearance/prefs.ts).
export {
  PALETTES,
  NEUTRALS,
  DEFAULT_NEUTRAL,
  DEFAULT_LIGHT_ACCENT,
  DEFAULT_DARK_ACCENT,
  defaultAccentPalette,
  RADII,
  WIDGET_RADII,
  MIN_WIDGET_WIDTHS,
  GRADIENT_ACCENTS,
  gradientAccentCss,
  NEUTRAL_HEX,
  DENSITIES,
  LOGOS,
  HEADER_POSITIONS,
  HEADER_DIRECTIONS,
  RAIL_SIDES,
  HEADER_TABS,
  SPLASH_LOADERS,
  SKELETON_MOTIONS,
  CANVAS_PATTERNS,
  CANVAS_PATTERN_SCALES,
  CANVAS_VIGNETTES,
  AURORA_MOTIONS,
  LETTER_SPACINGS,
  ELEVATIONS,
  GLASS_LEVELS,
  PANEL_GLASS,
  WIDGET_SURFACES,
  WIDGET_HOVERS,
  PREMIUM_CANVAS_PATTERNS,
  PREMIUM_SPLASH_LOADERS,
  isPremiumCanvasPattern,
  isPremiumSplashLoader,
  requiredTier,
  usesPremiumAppearance,
  gatePremiumPrefs,
  SPLASH_LOADER_COLOR_DEFAULTS,
  resolveSplashLoaderColors,
  resolveBootSplashColors,
  SANS_FONTS,
  MONO_FONTS,
  accentSwatchBackground,
  GRADIENT_ANGLES,
  DEFAULT_GRADIENT_ANGLE,
  defaultAppearance,
  mergePrefs,
  sanitizePrefs,
  sameLook,
  canonicalLook
} from '~/utils/appearance/prefs'
export type {
  Palette,
  Neutral,
  RadiusKey,
  WidgetRadiusKey,
  MinWidgetWidthKey,
  GradientAccent,
  GradientAccentDef,
  DensityKey,
  LogoMode,
  HeaderPositionKey,
  HeaderDirectionKey,
  RailSideKey,
  HeaderTabsKey,
  SplashLoaderKey,
  SkeletonMotionKey,
  CanvasPatternKey,
  CanvasPatternScaleKey,
  CanvasVignetteKey,
  AuroraMotionKey,
  LetterSpacingKey,
  ElevationKey,
  GlassLevelKey,
  PanelGlassKey,
  WidgetSurfaceKey,
  WidgetHoverKey,
  SplashLoaderThemeColors,
  Accent,
  Surfaces,
  TextColors,
  WidgetColors,
  CanvasColors,
  PanelColors,
  ModalColors,
  ToastColors,
  ProfileColors,
  ThemeDef,
  AppearancePrefs,
  ResettableSection
} from '~/utils/appearance/prefs'
export type { UserTheme } from '~/themes/contract'

const STORAGE_KEY = 'nexow-appearance'
// useState id only — theme storage moved to one-key-per-theme (themeStore.ts);
// the same-named localStorage key is the LEGACY array, migrated then removed.
const THEMES_KEY = 'nexow-appearance-themes'
// The saved theme currently being edited. Ephemeral (not persisted): it's
// re-seeded from `activePreset` on load, so we don't add a stored key/migration.
const EDITING_KEY = 'nexow-appearance-editing'
const STYLE_ID = 'nexow-appearance'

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
  // Loading placeholders held still. `nexow-skeleton` rides every USkeleton (app.config)
  // and the hand-drawn ghosts; !important beats their scoped keyframes, and the
  // pseudo-elements catch the ones that sweep a ::before/::after across.
  if (p.skeletonMotion === 'static') {
    blocks.push('html:root .nexow-skeleton,html:root .nexow-skeleton::before,html:root .nexow-skeleton::after{animation:none!important;}')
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
      case 'logo': prefs.value.logo = d.logo; prefs.value.brandLogo = d.brandLogo; break
      case 'letterSpacing': prefs.value.letterSpacing = d.letterSpacing; break
      case 'elevation': prefs.value.elevation = d.elevation; break
      case 'glass': prefs.value.glass = d.glass; break
      case 'profileGlow': prefs.value.profileGlow = d.profileGlow; break
      case 'layout':
        prefs.value.headerPosition = d.headerPosition
        prefs.value.headerDirection = d.headerDirection
        prefs.value.railSide = d.railSide
        prefs.value.headerTabs = d.headerTabs
        break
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
      case 'skeletonMotion': prefs.value.skeletonMotion = d.skeletonMotion; break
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
