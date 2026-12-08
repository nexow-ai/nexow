// The widget theme palette — the light/dark colors handed to a generated widget so
// it matches the app, plus the Appearance overrides hook. DOM-free leaf.
// (Split out of the old app/utils/widgetContract.ts.)

// The ThemeDef type is imported type-only (erased at runtime), so this stays a
// leaf module even though it knows how to read a theme.
import type { SkeletonMotionKey, ThemeDef } from '~/composables/settings/useAppearance'
import { resolveAccentHex } from '~/utils/appearance/accent'

export interface WidgetTheme {
  dark: boolean
  colors: {
    background: string
    text: string
    grid: string
    up: string
    down: string
    accent: string
  }
  /** CSS font-family for the widget body (the user's Appearance font, by name). */
  font?: string
  /** Control corner radius (the app's --ui-radius). */
  radius?: string
  /** Themes → Loader: `static` stills `.nx-skeleton` (default animated). */
  skeleton?: SkeletonMotionKey
}

/** The app theme palette handed to a widget so it matches light/dark mode.
 *  `overrides` lets the Appearance settings tint individual colors (any omitted
 *  field falls back to the built-in light/dark default). */
export function widgetTheme(dark: boolean, overrides?: Partial<WidgetTheme['colors']>): WidgetTheme {
  const base = dark
    ? { background: '#0a0a0a', text: '#e5e5e5', grid: '#262626', up: '#22c55e', down: '#ef4444', accent: '#3b82f6' }
    : { background: '#ffffff', text: '#171717', grid: '#e5e5e5', up: '#16a34a', down: '#dc2626', accent: '#2563eb' }
  if (overrides) {
    for (const k of Object.keys(overrides) as (keyof WidgetTheme['colors'])[]) {
      const v = overrides[k]
      if (v) base[k] = v
    }
  }
  return { dark, colors: base }
}

/**
 * The palette a widget gets under `theme` — the ONE place that decides how a
 * ThemeDef becomes a widget palette, so the running widget and any preview of it
 * can't disagree. Precedence, per field: the explicit Widgets override, then the
 * app-level value it inherits from (accent ← the app accent, background ← Surfaces → Background, text ←
 * Text → Body, grid ← Surfaces → Border, since grid lines read as borders), then
 * widgetTheme's built-in light/dark default.
 */
export function widgetColorsFor(t: ThemeDef, dark: boolean): WidgetTheme['colors'] {
  const w = t.widgets
  return widgetTheme(dark, {
    up: w.up ?? undefined,
    down: w.down ?? undefined,
    grid: w.grid ?? t.surfaces.border ?? undefined,
    // No widget-specific accent → the app's own accent, so widgets match the chrome.
    accent: w.accent ?? (t.accent ? resolveAccentHex(t.accent) : undefined),
    background: w.bg ?? t.surfaces.bg ?? undefined,
    text: w.text ?? t.text.body ?? undefined
  }).colors
}
