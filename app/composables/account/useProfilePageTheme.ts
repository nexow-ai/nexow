// Applies a profile owner's appearance preset on the public /<username> page by
// temporarily overriding the global appearance apply layer.

import { profilePageThemeOverride } from '~/utils/profile/theme'

export function useProfilePageTheme(presetId: MaybeRefOrGetter<string | null | undefined>) {
  watch(
    () => toValue(presetId),
    (id) => { profilePageThemeOverride.value = id ?? null },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    profilePageThemeOverride.value = undefined
  })
}
