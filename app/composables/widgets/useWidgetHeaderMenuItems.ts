// Checkbox rows for the widget header's chrome — shared by the header bar's own
// right-click menu and the widget context menu's "Header items" submenu, the way
// usePanelBehaviorMenuItems is shared by the panel bar and the panel surfaces.
import type { ContextMenuItem } from '@nuxt/ui'
import { useI18n } from '#imports'
import { WIDGET_HEADER_ITEMS, useWidgetHeaderItems } from '~/composables/widgets/useWidgetHeaderItems'

export function useWidgetHeaderMenuItems() {
  const { t } = useI18n({ useScope: 'global' })
  const { isVisible, toggle, anyHidden, showAll } = useWidgetHeaderItems()

  const headerItemRows = computed<ContextMenuItem[]>(() =>
    WIDGET_HEADER_ITEMS.map(item => ({
      label: t(item.labelKey),
      icon: item.icon,
      type: 'checkbox' as const,
      checked: isVisible(item.id),
      onSelect: () => toggle(item.id)
    }))
  )

  /** Groups ready for UiContextMenu, or for a menu row's `children` flyout.
   *  "Show all" only appears once something is actually hidden. */
  const headerItemGroups = computed<ContextMenuItem[][]>(() =>
    [
      anyHidden.value
        ? [{
            label: t('widget.headerItems.showAll'),
            icon: 'i-lucide-rotate-ccw',
            onSelect: () => showAll()
          }]
        : [],
      headerItemRows.value
    ].filter(group => group.length)
  )

  return { headerItemRows, headerItemGroups, anyHidden }
}
