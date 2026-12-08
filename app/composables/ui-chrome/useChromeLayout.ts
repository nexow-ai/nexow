// Where the chrome sits, resolved from the theme for this device class: the header
// (screens bar) on the top or bottom edge and reading left-to-right or mirrored,
// and the workspace rail docked left or right. The theme stores a desktop and a
// mobile choice for the header; "mobile" is the same narrow-window test that drops
// the rail (usePanelBehavior.isPhone), so the rail side is desktop-only.

export function useChromeLayout() {
  const { effectivePrefs } = useAppearance()
  const { isPhone } = usePanelBehavior()

  const device = computed(() => (isPhone.value ? 'mobile' : 'desktop'))
  const headerBottom = computed(() => effectivePrefs.value.headerPosition[device.value] === 'bottom')
  const headerRtl = computed(() => effectivePrefs.value.headerDirection[device.value] === 'rtl')
  const railRight = computed(() => !isPhone.value && effectivePrefs.value.railSide === 'right')
  /** The header carries the workspaces and the rail the screens (desktop only). */
  const workspacesInHeader = computed(() => !isPhone.value && effectivePrefs.value.headerTabs === 'workspaces')

  /** The side a popover opens on when its trigger lives in the header / the rail. */
  const headerMenuSide = computed(() => (headerBottom.value ? 'top' as const : 'bottom' as const))
  const railMenuSide = computed(() => (railRight.value ? 'left' as const : 'right' as const))

  return { headerBottom, headerRtl, railRight, workspacesInHeader, headerMenuSide, railMenuSide }
}
