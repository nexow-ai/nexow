// Profile page theme override — when set, useAppearance applies the owner's
// preset instead of the viewer's personal theme on /:username.

import {
  defaultAppearance,
  type AppearancePrefs
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'

export const DEFAULT_PROFILE_THEME_PRESET = 'nexow'

export type ProfileThemePresetId = (typeof PRESETS)[number]['id']

/** `undefined` = not on a public profile page; otherwise the owner's preset id. */
export const profilePageThemeOverride = ref<string | null | undefined>(undefined)

export function isProfileThemePresetId(value: string | null | undefined): value is ProfileThemePresetId {
  return !!value && PRESETS.some((preset) => preset.id === value)
}

export function resolveProfileThemePreset(value: string | null | undefined): ProfileThemePresetId {
  return isProfileThemePresetId(value) ? value : DEFAULT_PROFILE_THEME_PRESET
}

export function resolveProfileThemePrefs(value: string | null | undefined): AppearancePrefs {
  return applyPreset(defaultAppearance(), resolveProfileThemePreset(value))
}

export function isProfilePageThemeActive(): boolean {
  return profilePageThemeOverride.value !== undefined
}
