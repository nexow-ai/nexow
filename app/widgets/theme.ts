// The widget theme palette — the light/dark colors handed to a generated widget so
// it matches the app, plus the Appearance overrides hook. DOM-free leaf.
// (Split out of the old app/utils/widgetContract.ts.)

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
