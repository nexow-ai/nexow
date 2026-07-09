// Applies a profile owner's appearance preset on the public /<username> page.

import {
  buildScopedAppearanceCss,
  PROFILE_PAGE_STYLE_ID,
  resolveProfileThemePrefs
} from '~/utils/profile/theme'

export function useProfilePageTheme(presetId: MaybeRefOrGetter<string | null | undefined>) {
  const colorMode = useColorMode()

  watchEffect(() => {
    if (!import.meta.client) return
    const prefs = resolveProfileThemePrefs(toValue(presetId))
    const activeKey: 'light' | 'dark' = colorMode.value === 'dark' ? 'dark' : 'light'
    const css = buildScopedAppearanceCss(prefs, activeKey)
    let el = document.getElementById(PROFILE_PAGE_STYLE_ID) as HTMLStyleElement | null
    if (!el) {
      el = document.createElement('style')
      el.id = PROFILE_PAGE_STYLE_ID
      document.head.appendChild(el)
    }
    el.textContent = css
  })

  onBeforeUnmount(() => {
    document.getElementById(PROFILE_PAGE_STYLE_ID)?.remove()
  })
}
