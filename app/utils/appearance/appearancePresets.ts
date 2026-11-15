// Built-in appearance templates + import/export helpers.
//
// A template is a deep-partial patch resolved over the DEFAULTS (see applyPreset)
// so applying one always produces exactly the look its card previews. Selecting
// one stamps `activePreset`; any manual edit clears it back to null ("Custom").
// Export/import round-trips the full, resolved prefs as JSON so a user can share
// a theme.
//
// The templates themselves live in ~/themes/presets, one file per gallery shelf
// (minimal / moody / soft / vivid / premium). This module stays the public API.
//
// TIERS. Every template OUTSIDE the `premium` shelf must resolve to
// `requiredTier() === 'free'` — a starting point that renders half-gated is a
// worse first impression than no template at all. In practice that means the
// palette knobs (surfaces, text, canvas, panels, widget colours, neutral tint),
// the type scale (fonts, density, tracking, radius) and the free enum members are
// fair game, while gradient accents, aurora, glass panels, non-dot canvas
// patterns, elevation and the animated splash loaders are not. The `premium`
// shelf is the deliberate exception: each of those templates reaches ABOVE free
// (that's its point), and the pickers open the plans upgrade instead of applying
// it to an account that can't render it. `test/utils/appearance.test.ts` enforces
// both halves.

import {
  mergePrefs, sanitizePrefs, defaultAppearance, requiredTier,
  type AppearancePrefs
} from '~/composables/settings/useAppearance'
import type { AppearanceTier } from '~/billing/entitlements'
import type { AppearancePreset } from '~/themes/presets/build'
import type { PresetCollection } from '~/themes/presets/collections'
import { MINIMAL_PRESETS } from '~/themes/presets/minimal'
import { MOODY_PRESETS } from '~/themes/presets/moody'
import { SOFT_PRESETS } from '~/themes/presets/soft'
import { VIVID_PRESETS } from '~/themes/presets/vivid'
import { PREMIUM_PRESETS } from '~/themes/presets/premium'

export type { AppearancePreset } from '~/themes/presets/build'

/** The first fold of the gallery's "All" view: one or two from every shelf, two
 *  premium among them, the flagship first. Everything else follows in shelf
 *  order. */
const FEATURED = ['nexow', 'midnight', 'aurora', 'synthwave', 'abyss', 'sakura', 'mainframe', 'graphite']

function featuredFirst(all: AppearancePreset[]): AppearancePreset[] {
  const rank = (id: string) => {
    const i = FEATURED.indexOf(id)
    return i === -1 ? FEATURED.length : i
  }
  // Array.prototype.sort is stable, so the non-featured keep their shelf order.
  return [...all].sort((a, b) => rank(a.id) - rank(b.id))
}

export const PRESETS: AppearancePreset[] = featuredFirst([
  ...MINIMAL_PRESETS,
  ...MOODY_PRESETS,
  ...SOFT_PRESETS,
  ...VIVID_PRESETS,
  ...PREMIUM_PRESETS
])

/** A template as the pickers render it: the resolved look and what it costs. */
export interface PresetLook {
  id: string
  label: string
  collection: PresetCollection
  prefs: AppearancePrefs
  /** `requiredTier(prefs)` — derived, never declared, so it can't drift from
   *  the tier tables. */
  tier: AppearanceTier
}

let _looks: PresetLook[] | null = null

/** Every template resolved once (applyPreset + requiredTier), in gallery order.
 *  Memoised: presets are static and deterministic, and both pickers would
 *  otherwise re-resolve the whole catalogue on every render. Treat the result
 *  as read-only. */
export function presetLooks(): PresetLook[] {
  if (!_looks) {
    _looks = PRESETS.map((p) => {
      const prefs = applyPreset(p.id)
      return { id: p.id, label: p.label, collection: p.collection, prefs, tier: requiredTier(prefs) }
    })
  }
  return _looks
}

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
