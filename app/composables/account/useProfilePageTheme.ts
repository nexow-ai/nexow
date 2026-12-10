// Applies a profile owner's theme (snapshot, or legacy preset fallback) on the
// public /<username> page by temporarily overriding the global appearance apply
// layer.
//
// A profile whose owner never picked a theme does NOT override anything: the
// page then wears the visitor's own appearance, like the rest of the app. It used
// to fall back to the dark "nexow" preset, so an untouched profile opened as a
// dark, green page that looked like another product.

import { hasProfileThemeSnapshot, isProfileThemePresetId, profilePageThemeOverride, type ProfileThemeSource } from '~/utils/profile/theme'

/** The owner chose a look: a saved theme snapshot or a known preset. */
export function hasChosenProfileTheme(src: ProfileThemeSource | null | undefined): src is ProfileThemeSource {
  return !!src && (hasProfileThemeSnapshot(src.profile_theme) || isProfileThemePresetId(src.profile_theme_preset))
}

export function useProfilePageTheme(
  source: MaybeRefOrGetter<ProfileThemeSource | null | undefined>,
  active: MaybeRefOrGetter<boolean> = true
) {
  watch(
    () => [toValue(active), toValue(source)] as const,
    ([isActive, src]) => {
      profilePageThemeOverride.value = isActive && hasChosenProfileTheme(src) ? src : undefined
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    profilePageThemeOverride.value = undefined
  })
}
