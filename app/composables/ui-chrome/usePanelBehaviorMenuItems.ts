import type { ContextMenuItem } from '@nuxt/ui'
import { useI18n } from '#imports'

/** Checkbox items for panel layout behavior — shared by panel bar and panel surface context menus. */
export function usePanelBehaviorMenuItems() {
  const { t } = useI18n({ useScope: 'global' })
  const {
    panelSwitcher,
    panelOverlay,
    panelResizable,
    panelSameSize,
    switcherActive,
    switcherLocked,
    overlayActive,
    overlayLocked
  } = usePanelBehavior()

  const behaviorItems = computed<ContextMenuItem[]>(() => [
    {
      label: t('settings.appearance.panels.switcher'),
      icon: 'i-lucide-square-stack',
      type: 'checkbox' as const,
      checked: switcherActive.value,
      // Forced on + locked on small screens (can't fit two panels side by side).
      disabled: switcherLocked.value,
      onSelect: () => { if (!switcherLocked.value) panelSwitcher.value = !panelSwitcher.value }
    },
    {
      label: t('settings.appearance.panels.overlay'),
      icon: 'i-lucide-layers',
      type: 'checkbox' as const,
      checked: overlayActive.value,
      disabled: overlayLocked.value,
      onSelect: () => { if (!overlayLocked.value) panelOverlay.value = !panelOverlay.value }
    },
    {
      label: t('settings.appearance.panels.resizable'),
      icon: 'i-lucide-move-horizontal',
      type: 'checkbox' as const,
      checked: panelResizable.value,
      onSelect: () => { panelResizable.value = !panelResizable.value }
    },
    {
      label: t('settings.appearance.panels.sameSize'),
      icon: 'i-lucide-columns-2',
      type: 'checkbox' as const,
      checked: panelSameSize.value,
      onSelect: () => { panelSameSize.value = !panelSameSize.value }
    }
  ])

  return { behaviorItems }
}
