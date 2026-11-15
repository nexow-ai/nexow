// Where the panel toggles (Widgets / Copilot / …) live: the header's right end, or the
// bottom of the workspace sidebar.
//
// `inSidebar` is the user's CHOICE (a device-local pref). `inRail` is what actually
// happens, because the sidebar is not always there to take them: a closed rail, an
// auto-hiding one (the buttons would vanish with it every time the pointer left) and
// phone layouts (no rail at all) all leave the buttons in the header rather than
// stranding them. `canUseSidebar` is the same test, for the menu to offer the move only
// when it would show.
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

export function usePanelButtonsPlacement() {
  const inSidebar = usePersistedBooleanState('nexow-panel-buttons-in-sidebar', false)
  const { railOpen, railAutoHide } = useWorkspaceRail()
  const { isPhone } = usePanelBehavior()

  const canUseSidebar = computed(() => railOpen.value && !railAutoHide.value && !isPhone.value)
  const inRail = computed(() => inSidebar.value && canUseSidebar.value)

  function moveToSidebar() { inSidebar.value = true }
  function moveToHeader() { inSidebar.value = false }

  return { inSidebar, inRail, canUseSidebar, moveToSidebar, moveToHeader }
}
