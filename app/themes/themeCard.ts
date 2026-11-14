// What a theme CARD paints — the pure half of components/themes/ThemeCard.vue.
//
// A card is a miniature Nexow drawn in ONE theme's own colours, independent of
// whatever the app is wearing: the scoped `--ui-*` vars come from scopedThemeVars
// (the same mapping community post cards use), and the canvas vars are written
// out in full so the real `.canvas-grid` / `.canvas-pattern--*` / `.canvas-
// vignette` rules in main.css paint the card's pattern from THIS theme rather
// than inheriting the app's globally emitted `--nexow-canvas-*`.
//
// Cards paint the RAW look, never the tier-gated one — on the premium shelf the
// full look is the pitch. Everything here is static: no blur filters, no
// infinite animation, no backdrop-filter — a gallery is ~40 of these at once.

import {
  accentGradientDef, accentSwatchBackground, resolveAccentHex,
  CANVAS_PATTERN_SCALES, CANVAS_VIGNETTES, AURORA_MOTIONS, PANEL_GLASS,
  RADII, WIDGET_RADII, SANS_FONTS,
  type AppearancePrefs, type CanvasPatternKey, type WidgetSurfaceKey
} from '~/composables/settings/useAppearance'
import { scopedThemeVars } from '~/utils/appearance/scopedTheme'
import { widgetColorsFor } from '~/widgets/theme'
import type { PlanTierKey } from '~/themes/tiers'
import type { PresetCollection } from '~/themes/presets/collections'

/** One tile in a theme grid. Parents own apply / dirty / share logic and hand
 *  over menu items + badges per tile. */
export interface ThemeGridItem {
  id: string
  label: string
  /** The full look the card paints. */
  prefs: AppearancePrefs
  /** The gallery shelf (built-in templates only). */
  collection?: PresetCollection
  selected?: boolean
  shared?: boolean
  dirty?: boolean
  /** A plan marker on the card. With `locks`, the whole card opens the upgrade
   *  (`onClick`) instead of selecting — a premium template the account can't
   *  render. Without it, it's the quiet "needs {tier}" marker on a saved theme. */
  tier?: { accent: string, label: string, mark: PlanTierKey, onClick: () => void, locks?: boolean } | null
  /** UDropdownMenu items for the hover kebab. */
  menu?: Array<Array<Record<string, unknown>>>
}

/** The static rainbow an RGB-mode accent sweeps through, frozen for a card. */
const RGB_STRIP = 'linear-gradient(90deg,#ff3b3b,#ffb13b,#f5ff3b,#3bff6e,#3bd7ff,#8b5bff,#ff3bd4)'

export interface ThemeCardScene {
  /** Inline custom properties for the card body. */
  vars: Record<string, string>
  pattern: CanvasPatternKey
  vignette: boolean
  /** Static aurora wash (two radial gradients), or null when off. */
  aurora: string | null
  /** CSS background for the accent pill — gradient-aware, rainbow in RGB mode. */
  accentFill: string
  /** One representative accent hex (ring, check chip). */
  accentHex: string
  /** Readable ink on top of `accentHex`. */
  onAccent: string
  widget: {
    surface: WidgetSurfaceKey
    background: string
    border: string
    radius: string
    text: string
    up: string
    down: string
    grid: string
    accent: string
  }
  panel: { background: string, border: string, glow: boolean, beam: boolean }
  pillRadius: string
  font: string
}

/** Relative luminance of a #rrggbb colour (WCAG). Non-hex → mid-grey. */
function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 0.2
  const n = parseInt(m[1]!, 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

/** Black or white, whichever reads better on `hex`. */
export function inkOn(hex: string): string {
  return luminance(hex) > 0.42 ? '#0a0a0a' : '#ffffff'
}

/** Half a rem value, for a box drawn at roughly half scale. */
function halfRem(rem: string): string {
  const v = Number.parseFloat(rem)
  return Number.isFinite(v) ? `${v / 2}rem` : '0rem'
}

/** Mix `color` toward transparent — hue-safe (premultiplied), unlike mixing an
 *  accent into a surface in oklch. */
function tint(color: string, pct: number): string {
  return `color-mix(in srgb, ${color} ${pct}%, transparent)`
}

export function themeCardScene(prefs: AppearancePrefs, mode: 'light' | 'dark'): ThemeCardScene {
  const t = prefs.themes[mode]
  const dark = mode === 'dark'
  const accentHex = resolveAccentHex(t.accent)
  const wc = widgetColorsFor(t, dark)

  const vars: Record<string, string> = {
    ...scopedThemeVars(t, mode),
    // Written whole so the app's own --nexow-canvas-* never leak in.
    '--nexow-canvas-bg': t.canvas.bg ?? 'var(--ui-bg)',
    '--nexow-canvas-grid': t.canvas.grid ?? 'color-mix(in oklch, var(--ui-text-dimmed) 45%, transparent)',
    '--nexow-canvas-cell': `${Math.max(4, Math.round(CANVAS_PATTERN_SCALES[prefs.canvasPatternScale] / 3))}px`,
    '--nexow-vignette': String(CANVAS_VIGNETTES[prefs.canvasVignette])
  }

  // Aurora: the drifting blobs, frozen into two soft washes in the accent's own
  // stops (or one hue twice for a flat accent).
  let aurora: string | null = null
  if (prefs.canvasAurora) {
    const g = accentGradientDef(t.accent)
    const a = g?.from ?? accentHex
    const b = g?.to ?? accentHex
    const strength = Math.round(Math.min(1, 0.42 * AURORA_MOTIONS[prefs.auroraMotion].strength) * 100)
    aurora = [
      `radial-gradient(70% 90% at 12% 8%, ${tint(a, strength)}, transparent 70%)`,
      `radial-gradient(60% 80% at 88% 100%, ${tint(b, strength)}, transparent 72%)`
    ].join(',')
  }

  // Widget shell, per surface style.
  const explicitBg = t.widgets.bg
  const surface = prefs.widgetSurface
  const widgetBackground = {
    default: explicitBg ?? tint('var(--ui-bg-elevated)', 78),
    solid: explicitBg ?? 'var(--ui-bg-elevated)',
    glass: tint(explicitBg ?? 'var(--ui-bg-elevated)', 42),
    outline: 'transparent'
  }[surface]
  const widgetBorder = surface === 'outline'
    ? tint(accentHex, 60)
    : surface === 'glass' ? tint('#ffffff', dark ? 14 : 70) : 'var(--ui-border)'

  // Panel strip: glass makes it translucent; accent border / beam / glow light
  // its leading edge.
  const panelBase = t.panels.bg ?? 'var(--ui-bg)'
  const glassTint = PANEL_GLASS[prefs.panelGlass].tint
  const panelBackground = glassTint < 100 ? tint(panelBase, glassTint) : panelBase
  const lit = prefs.panelAccentBorder || prefs.panelEdgeBeam

  return {
    vars,
    pattern: prefs.canvasPattern,
    vignette: prefs.canvasVignette !== 'off',
    aurora,
    accentFill: prefs.rgbMode ? RGB_STRIP : accentSwatchBackground(t.accent),
    accentHex,
    onAccent: inkOn(accentHex),
    widget: {
      surface,
      background: widgetBackground,
      border: widgetBorder,
      radius: halfRem(WIDGET_RADII[prefs.widgetRadius]),
      text: t.widgets.text ?? t.text.heading ?? 'var(--ui-text-highlighted)',
      up: wc.up,
      down: wc.down,
      grid: t.widgets.grid ?? 'var(--ui-border)',
      accent: wc.accent
    },
    panel: {
      background: panelBackground,
      border: lit ? accentHex : (t.panels.border ?? 'var(--ui-border)'),
      glow: prefs.panelGlow,
      beam: prefs.panelEdgeBeam
    },
    pillRadius: RADII[prefs.radius],
    font: SANS_FONTS[prefs.fonts.sans]?.stack ?? SANS_FONTS.default!.stack
  }
}

// Built-in looks are static objects (memoised by presetLooks), so their scenes are
// too: cache per object + mode. Without this, every editor tick that rebuilds the
// grid's items would re-derive ~40 scenes (each a neutral-ramp synthesis) for
// looks that cannot have changed.
const _scenes = new WeakMap<AppearancePrefs, Partial<Record<'light' | 'dark', ThemeCardScene>>>()

/** themeCardScene, memoised for a look that never mutates. Never pass a live,
 *  reactive look here — it would keep painting its first state. */
export function staticThemeCardScene(prefs: AppearancePrefs, mode: 'light' | 'dark'): ThemeCardScene {
  let byMode = _scenes.get(prefs)
  if (!byMode) _scenes.set(prefs, byMode = {})
  return byMode[mode] ??= themeCardScene(prefs, mode)
}
