// Built-in appearance presets + import/export helpers.
//
// A preset is a deep-partial patch resolved over the DEFAULTS (see applyPreset)
// so applying one always produces exactly the look its swatch previews.
// Selecting one stamps `activePreset`; any manual edit clears it back to null
// ("Custom"). Export/import round-trips the full, resolved prefs as JSON so a
// user can share a theme.

import {
  mergePrefs, sanitizePrefs, defaultAppearance, type AppearancePrefs, type ThemeDef
} from '~/composables/settings/useAppearance'

export interface AppearancePreset {
  id: string
  label: string
  patch: () => Partial<AppearancePrefs>
}

function theme(accent: ThemeDef['accent'], neutral: ThemeDef['neutral'], surfaces?: Partial<ThemeDef['surfaces']>): Partial<ThemeDef> {
  return {
    accent,
    neutral,
    neutralCustom: null,
    surfaces: { bg: null, elevated: null, border: null, ...surfaces },
    text: { heading: null, body: null, muted: null }
  }
}

export const PRESETS: AppearancePreset[] = [
  {
    id: 'nexow',
    label: 'Nexow',
    patch: () => ({
      themes: {
        light: theme({ type: 'palette', name: 'teal' }, 'zinc'),
        dark: theme({ type: 'palette', name: 'green' }, 'zinc')
      } as AppearancePrefs['themes'],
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
        light: theme({ type: 'palette', name: 'green' }, 'gray'),
        dark: theme({ type: 'palette', name: 'green' }, 'neutral', { bg: '#0a0a0a' })
      } as AppearancePrefs['themes'],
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
        light: theme({ type: 'custom', hex: '#268bd2' }, 'stone', { bg: '#fdf6e3' }),
        dark: theme({ type: 'custom', hex: '#268bd2' }, 'slate', { bg: '#002b36' })
      } as AppearancePrefs['themes'],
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
        light: theme({ type: 'palette', name: 'rose' }, 'stone'),
        dark: theme({ type: 'palette', name: 'rose' }, 'zinc')
      } as AppearancePrefs['themes'],
      radius: 'xl',
      widgetRadius: 'lg',
      density: 'spacious'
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
