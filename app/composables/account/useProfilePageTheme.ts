// Applies a profile owner's theme (snapshot, or legacy preset fallback) on the
// public /<username> page by temporarily overriding the global appearance apply
// layer.

import { profilePageThemeOverride, type ProfileThemeSource } from '~/utils/profile/theme'

export function useProfilePageTheme(
  source: MaybeRefOrGetter<ProfileThemeSource | null | undefined>,
  active: MaybeRefOrGetter<boolean> = true
) {
  watch(
    () => [toValue(active), toValue(source)] as const,
    ([isActive, src]) => {
      profilePageThemeOverride.value = isActive ? (src ?? null) : undefined
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    profilePageThemeOverride.value = undefined
  })
}
