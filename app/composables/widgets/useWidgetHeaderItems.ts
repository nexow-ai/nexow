// Which pieces of chrome a widget's header bar carries: the connection logos and
// badges that lead the title, and the hover controls that trail it. Modeled on
// usePanels (the header's panel-button strip) — a catalogue of items plus a
// persisted map of hidden ids, flipped from the header's own right-click menu.
//
// App-wide rather than per widget: you dress the bar once and every widget
// follows, the same way the panel strip is one setting for the whole app.
//
// A hidden button can't be right-clicked, so a bar stripped bare would trap the
// user — hence the same checkbox rows also hang off the widget context menu
// (WidgetBox's "Header items" submenu), which is always reachable.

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
  { id: 'siteIcon', labelKey: 'widget.headerItems.siteIcon', icon: 'i-lucide-globe' },
  { id: 'connections', labelKey: 'widget.headerItems.connections', icon: 'i-lucide-plug' },
  { id: 'publicBadge', labelKey: 'widget.headerItems.publicBadge', icon: 'i-lucide-radio' },
  { id: 'publishLinks', labelKey: 'widget.headerItems.publishLinks', icon: 'i-lucide-store' },
  { id: 'usageBadge', labelKey: 'widget.headerItems.usageBadge', icon: 'i-lucide-users-round' },
  { id: 'offScreenLinks', labelKey: 'widget.headerItems.offScreenLinks', icon: 'i-lucide-corner-up-right' },
  // The four editor tabs plus the "Show widget" button that returns from them —
  // one row, since they are a single cluster you either use or you don't.
  { id: 'editorTabs', labelKey: 'widget.headerItems.editorTabs', icon: 'i-lucide-message-square' },
  { id: 'capture', labelKey: 'widget.headerItems.capture', icon: 'i-lucide-camera' },
  { id: 'publish', labelKey: 'widget.headerItems.publish', icon: 'i-lucide-share-2' },
  { id: 'rerender', labelKey: 'widget.headerItems.rerender', icon: 'i-lucide-refresh-cw' },
  { id: 'tile', labelKey: 'widget.headerItems.tile', icon: 'i-lucide-minimize' },
  { id: 'minimize', labelKey: 'widget.headerItems.minimize', icon: 'i-lucide-minimize-2' },
  { id: 'maximize', labelKey: 'widget.headerItems.maximize', icon: 'i-lucide-maximize-2' },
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

  /** True once anything has been hidden — gates the menu's "Show all" row. */
  const anyHidden = computed(() => WIDGET_HEADER_ITEMS.some(i => hidden.value[i.id]))

  function showAll() {
    hidden.value = {}
  }

  return { hidden, isVisible, toggle, anyHidden, showAll }
}
