// Profile page theme override — when set, useAppearance applies the owner's
// theme instead of the viewer's personal theme on /:username.
//
// A profile's theme is a full appearance snapshot (`profiles.profile_theme`,
// written canonicalized by the profile editor); the preset id column
// (`profile_theme_preset`, 0028) remains as the back-compat fallback for rows
// saved before snapshots existed. Snapshots are untrusted jsonb — every read
// path here clamps them through sanitizePrefs before they touch CSS.

import {
  sanitizePrefs,
  type AppearancePrefs
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'

export const DEFAULT_PROFILE_THEME_PRESET = 'nexow'

export type ProfileThemePresetId = (typeof PRESETS)[number]['id']

/** What a profile row carries about its theme: the full snapshot (preferred)
 *  plus the legacy preset id fallback. */
export interface ProfileThemeSource {
  profile_theme?: unknown | null
  profile_theme_preset?: string | null
}

/** The profile editor's picker value: a built-in preset (id + its resolved
 *  snapshot) or one of the user's own themes (snapshot only). */
export interface ProfileThemeSelection {
  preset: string | null
  snapshot: AppearancePrefs | null
}

/** `undefined` = not on a public profile page; otherwise the owner's theme source. */
export const profilePageThemeOverride = ref<ProfileThemeSource | null | undefined>(undefined)

export function isProfileThemePresetId(value: string | null | undefined): value is ProfileThemePresetId {
  return !!value && PRESETS.some((preset) => preset.id === value)
}

export function resolveProfileThemePreset(value: string | null | undefined): ProfileThemePresetId {
  return isProfileThemePresetId(value) ? value : DEFAULT_PROFILE_THEME_PRESET
}

/** Whether `value` is an object-shaped theme snapshot worth sanitizing. */
export function hasProfileThemeSnapshot(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function resolveProfileThemePrefs(src: ProfileThemeSource | null | undefined): AppearancePrefs {
  if (src && hasProfileThemeSnapshot(src.profile_theme)) return sanitizePrefs(src.profile_theme)
  return applyPreset(resolveProfileThemePreset(src?.profile_theme_preset))
}

/** Fold the theme's Profile domain into the page-level surfaces for rendering the
 *  public profile PAGE (the apply layer swaps to these prefs while /:username is
 *  up). Card-scoped fields (cardBg/cardBorder/accent) are applied per card via
 *  scopedThemeVars — only the page background belongs at this level. */
export function profileSurfacePrefs(prefs: AppearancePrefs): AppearancePrefs {
  const next = JSON.parse(JSON.stringify(prefs)) as AppearancePrefs
  for (const k of ['light', 'dark'] as const) {
    const t = next.themes[k]
    if (t.profile.bg) t.surfaces = { ...t.surfaces, bg: t.profile.bg }
    if (t.profile.heading) t.text = { ...t.text, heading: t.profile.heading }
  }
  return next
}

export function isProfilePageThemeActive(): boolean {
  return profilePageThemeOverride.value !== undefined
}
