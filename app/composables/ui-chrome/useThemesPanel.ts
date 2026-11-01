// The Themes view — the theme library and the full appearance editor — as it
// lives inside the Settings panel (Settings → Themes). It was a top-level side
// panel until 2026-11-01; it folded into Settings to thin the header strip, and
// this composable kept its name so callers (the marketplace's empty Themes shelf,
// the native launch hand-off, the `toggle-themes` shortcut) don't have to know
// where it is hosted.

export const useThemesPanel = () => {
  const { settingsOpen, settingsTab, openSettings } = useSettings()

  const showing = () => settingsOpen.value && settingsTab.value === 'themes'

  /** True while Settings is open on its Themes tab. Writable so a toggle reads
   *  naturally: true opens it there; false closes Settings, but only when it is
   *  showing Themes — never someone's Shortcuts or Security tab. */
  const themesOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openSettings('themes')
      else if (showing()) settingsOpen.value = false
    }
  })

  function openThemes() {
    openSettings('themes')
  }

  return { themesOpen, openThemes }
}
