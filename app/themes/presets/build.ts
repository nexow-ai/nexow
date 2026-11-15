// The small vocabulary every built-in template is written in. A template is a
// deep-partial patch resolved over the DEFAULTS (see applyPreset in
// ~/utils/appearance/appearancePresets), so the helpers here only shape the
// per-mode ThemeDef halves; structural knobs (fonts, radius, glass, …) sit
// beside them in each preset's patch.
//
// Leaf module: runtime imports come from ~/themes/domains only, types from
// useAppearance — the same one-way flow as the rest of ~/themes.

import type {
  AppearancePrefs, ThemeDef, Accent, Palette, Neutral, GradientAccent
} from '~/composables/settings/useAppearance'
import { COLOR_DOMAIN_KEYS, emptyDomain, type ColorDomainKey } from '~/themes/domains'
import type { PresetCollection } from '~/themes/presets/collections'

export interface AppearancePreset {
  id: string
  /** A proper name — shown as-is in every locale. */
  label: string
  /** Which shelf of the template gallery it sits on. Everything outside
   *  `premium` must resolve to the free tier (a test enforces it). */
  collection: PresetCollection
  patch: () => Partial<AppearancePrefs>
}

/** One half (light or dark) of a template: the accent + neutral, plus whichever
 *  colour domains it repaints. A domain the spec stays silent about renders
 *  "Auto" — derived from the neutral ramp like an untouched theme. */
export type ThemeSpec = { [D in ColorDomainKey]?: Partial<ThemeDef[D]> } & {
  accent: Accent
  neutral: Neutral
  /** Tints the WHOLE neutral ramp (chrome, borders, muted text) toward this hue,
   *  which is what makes a template read as one material rather than a recoloured
   *  accent on grey. In light mode it also becomes the page background. */
  neutralCustom?: string
}

export const pal = (name: Palette): Accent => ({ type: 'palette', name })
export const hex = (value: string): Accent => ({ type: 'custom', hex: value })
/** A built-in gradient accent — Supporter, so premium templates only. */
export const grad = (name: GradientAccent): Accent => ({ type: 'gradient', name })

/** Build a template's per-mode ThemeDef. Every colour domain is written whole —
 *  nulls where the spec is silent — so a template states a complete look and
 *  can't inherit a stray override from whatever was applied before. */
export function theme(spec: ThemeSpec): ThemeDef {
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
