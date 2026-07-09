// Applies a profile owner's appearance preset on the public /<username> page by
// temporarily overriding the global appearance apply layer.

import { profilePageThemeOverride } from '~/utils/profile/theme'

export function useProfilePageTheme(
  presetId: MaybeRefOrGetter<string | null | undefined>,
  active: MaybeRefOrGetter<boolean> = true
) {
  watch(
    () => [toValue(active), toValue(presetId)] as const,
    ([isActive, id]) => {
      profilePageThemeOverride.value = isActive ? (id ?? null) : undefined
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    profilePageThemeOverride.value = undefined
  })
}
