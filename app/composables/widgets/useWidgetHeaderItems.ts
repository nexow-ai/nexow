// Which pieces of chrome a widget's header bar carries: the connection logos and
// badges that lead the title, and the hover controls that trail it. Modeled on
// usePanels (the header's panel-button strip) — a catalogue of items plus a
// persisted map of hidden ids, flipped from the bar's own right-click menu.
//
// App-wide rather than per widget: you dress the bar once and every widget
// follows, the same way the panel strip is one setting for the whole app.

import type { ContextMenuItem } from '@nuxt/ui'
import { useI18n } from '#imports'
import { usePersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

export interface WidgetHeaderItemDef {
  id: string
  /** i18n key under `widget.headerItems.<id>` — the row's name in the menu. */
  labelKey: string
  icon: string
}

// Order here is the order the rows appear in the menu, which is the order the
// pieces sit in the bar: leading badges first, then the trailing controls.
export const WIDGET_HEADER_ITEMS: WidgetHeaderItemDef[] = [
  { id: 'widgetIcon', labelKey: 'widget.headerItems.widgetIcon', icon: 'i-lucide-image' },
  { id: 'siteIcon', labelKey: 'widget.headerItems.siteIcon', icon: 'i-lucide-globe' },
  { id: 'connections', labelKey: 'widget.headerItems.connections', icon: 'i-lucide-plug' },
  { id: 'publicBadge', labelKey: 'widget.headerItems.publicBadge', icon: 'i-lucide-radio' },
  { id: 'publishLinks', labelKey: 'widget.headerItems.publishLinks', icon: 'i-lucide-store' },
  { id: 'usageBadge', labelKey: 'widget.headerItems.usageBadge', icon: 'i-lucide-users-round' },
  { id: 'offScreenLinks', labelKey: 'widget.headerItems.offScreenLinks', icon: 'i-lucide-corner-up-right' },
  // Chat leads the hover controls — the one editor tab that is also in the bar.
  { id: 'chat', labelKey: 'widget.headerItems.chat', icon: 'i-lucide-message-square' },
  // The editor tabs — one row, since they are a single cluster you either use or
  // you don't. They no longer sit IN the bar: they are the hover footer that slides
  // up over the body (DashboardWidgetBoxFooter). The switch stays here so a bar
  // dressed before the move keeps its choice, and so there is one place to dress
  // the widget's chrome.
  { id: 'editorTabs', labelKey: 'widget.headerItems.editorTabs', icon: 'i-lucide-panel-bottom' },
  { id: 'capture', labelKey: 'widget.headerItems.capture', icon: 'i-lucide-camera' },
  { id: 'publish', labelKey: 'widget.headerItems.publish', icon: 'i-lucide-share-2' },
  { id: 'rerender', labelKey: 'widget.headerItems.rerender', icon: 'i-lucide-refresh-cw' },
  { id: 'tile', labelKey: 'widget.headerItems.tile', icon: 'i-lucide-minimize' },
  { id: 'minimize', labelKey: 'widget.headerItems.minimize', icon: 'i-lucide-minimize-2' },
  { id: 'maximize', labelKey: 'widget.headerItems.maximize', icon: 'i-lucide-maximize-2' },
  { id: 'fullscreen', labelKey: 'widget.headerItems.fullscreen', icon: 'i-lucide-maximize' },
  { id: 'close', labelKey: 'widget.headerItems.close', icon: 'i-lucide-x' }
]

const STORAGE_KEY = 'nexow-widget-header-hidden'

function isHiddenMap(v: unknown): v is Record<string, boolean> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function useWidgetHeaderItems() {
  // Map of hidden item ids → true. Default empty = the full bar, as it shipped.
  const hidden = usePersistedJsonState<Record<string, boolean>>(STORAGE_KEY, () => ({}), isHiddenMap)

  function isVisible(id: string): boolean {
    return !hidden.value[id]
  }

  function toggle(id: string) {
    // Replace, never mutate: the persistence watch is shallow (see usePersistedState).
    const next = { ...hidden.value }
    if (next[id]) delete next[id]
    else next[id] = true
    hidden.value = next
  }

  /** True once anything is hidden — gates the menu's "Show all" row. */
  const anyHidden = computed(() => WIDGET_HEADER_ITEMS.some(i => hidden.value[i.id]))

  function showAll() {
    hidden.value = {}
  }

  return { hidden, isVisible, toggle, anyHidden, showAll }
}

/** The bar's right-click menu: a checkbox per piece, plus a "Show all" reset
 *  once something is off. Shaped for UiContextMenu's item groups. */
export function useWidgetHeaderMenuItems() {
  const { t } = useI18n({ useScope: 'global' })
  const { isVisible, toggle, anyHidden, showAll } = useWidgetHeaderItems()

  const headerItemGroups = computed<ContextMenuItem[][]>(() =>
    [
      anyHidden.value
        ? [{
            label: t('widget.headerItems.showAll'),
            icon: 'i-lucide-rotate-ccw',
            onSelect: () => showAll()
          }]
        : [],
      WIDGET_HEADER_ITEMS.map(item => ({
        label: t(item.labelKey),
        icon: item.icon,
        type: 'checkbox' as const,
        checked: isVisible(item.id),
        onSelect: () => toggle(item.id)
      }))
    ].filter(group => group.length)
  )

  return { headerItemGroups }
}
