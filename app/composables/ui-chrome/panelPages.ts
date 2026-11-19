// The full-page views of the panels, in the app shell: /copilot, /marketplace,
// /connectors, /settings, /account, /widgets. A page is the panel's own component
// rendered in page mode (usePanelPage) — the same state, the same actions, the same
// stores as the side panel on the canvas, laid out for the width of a page.
//
// What a page needs beyond the panel catalogue lives here: which state holds its
// tab (so the tab can live in the URL, /settings/themes), how wide it reads best,
// and whether its tabs are a side list (long forms) or a top row (grids, chat).
// The PATH itself is in PANEL_ACTIONS, with the rest of the catalogue.

import type { Ref } from 'vue'
import { PANEL_ACTIONS } from './usePanels'
import { isCopilotTab } from './useCopilotPanel'
import { isAccountTab } from './useAccount'
import { MARKETPLACE_VIEWS } from './useMarketplacePanel'
import { isSettingsTab } from '~/composables/settings/useSettings'
import { isLibraryTab } from '~/composables/library/useWidgetLibrary'
import { CONNECTIONS_TABS } from '~/connections/connectionCatalog'
import { PANEL_KEYS, readDeepLink, stripDeepLink, type DeepLinkQuery } from '~/deeplink/params'

export interface PanelPageDef {
  /** The panel id, as in PANEL_ACTIONS. */
  id: string
  /** The shared state that holds the tab the panel shows. */
  tab: () => Ref<string>
  isTab: (value: string) => boolean
  /** The readable width of the page: forms read best narrow, grids want the room. */
  width: 'narrow' | 'medium' | 'full'
  /** Tabs as a list beside the content instead of a row above it. */
  sidenav: boolean
}

export const PANEL_PAGES: Record<string, PanelPageDef> = {
  copilot: {
    id: 'copilot',
    tab: () => useCopilotPanel().copilotTab as Ref<string>,
    isTab: isCopilotTab,
    width: 'medium',
    sidenav: false
  },
  marketplace: {
    id: 'marketplace',
    tab: () => useMarketplacePanel().marketplaceView as Ref<string>,
    isTab: (v) => (MARKETPLACE_VIEWS as readonly string[]).includes(v),
    width: 'full',
    sidenav: false
  },
  library: {
    id: 'library',
    tab: () => useWidgetLibrary().libraryTab as Ref<string>,
    isTab: isLibraryTab,
    width: 'full',
    sidenav: false
  },
  connectors: {
    id: 'connectors',
    tab: () => useConnectionsPanel().connectionsTab as Ref<string>,
    isTab: (v) => (CONNECTIONS_TABS as readonly string[]).includes(v),
    width: 'full',
    sidenav: false
  },
  settings: {
    id: 'settings',
    tab: () => useSettings().settingsTab as Ref<string>,
    isTab: isSettingsTab,
    width: 'narrow',
    sidenav: true
  },
  account: {
    id: 'account',
    tab: () => useAccount().accountTab as Ref<string>,
    isTab: isAccountTab,
    width: 'narrow',
    sidenav: true
  }
}

/** The page path of a panel, from the catalogue. */
export function panelPagePath(id: string): string | undefined {
  return PANEL_ACTIONS.find(a => a.id === id)?.path
}

/** The page a panel shortcut leads to in the app shell (see useAppShortcuts'
 *  `onPanelToggle`). The folded-in panels land on their host's tab. */
export const SHORTCUT_PAGES: Record<string, string> = {
  'toggle-copilot': '/copilot',
  'toggle-kwami': '/copilot/kwami',
  'toggle-account': '/account',
  'toggle-reputation': '/account/reputation',
  'toggle-community': '/community',
  'toggle-marketplace': '/marketplace',
  'toggle-store': '/marketplace/store',
  'toggle-library': '/widgets',
  'toggle-connectors': '/connectors',
  'toggle-settings': '/settings',
  'toggle-themes': '/settings/themes',
  'toggle-monitor': '/settings/performance'
}

/** Where the tab in the URL and the panel's tab state meet. `param` is the route's
 *  optional tab segment. Returns the tab to show (null: leave the state as it is)
 *  and the path the address bar should hold. */
export function resolvePageTab(def: PanelPageDef, basePath: string, param: string | undefined, current: string): { tab: string | null, path: string } {
  if (param && def.isTab(param)) return { tab: param, path: `${basePath}/${param}` }
  return { tab: null, path: def.isTab(current) ? `${basePath}/${current}` : basePath }
}

/**
 * The page an old panel link names, for a link that lands in the app shell.
 *
 * The canvas keeps its own links (`/?copilot=kwami`, `/?settings=themes`, the legacy
 * `/?panel=settings&tab=themes` and `/?kwami`…): there they still open the side
 * panel, as before. But the same query on a shell page (`/community/feed?settings`)
 * has no side panel to open, so it goes to the panel's page, on the tab the link
 * names when it is one. Read through the canvas's own parser, so every legacy form
 * it understands is understood here too. Null when the query names no panel page;
 * `query` is what is left of it once the panel keys are taken out.
 */
export function pagePathForDeepLink(query: DeepLinkQuery): { path: string, query: DeepLinkQuery } | null {
  const { surfaces } = readDeepLink(query)
  for (const key of PANEL_KEYS) {
    const sub = surfaces[key]
    if (sub === undefined) continue
    const def = PANEL_PAGES[key]
    const base = panelPagePath(key)
    if (!def || !base) continue
    return { path: sub && def.isTab(sub) ? `${base}/${sub}` : base, query: stripDeepLink(query) }
  }
  return null
}

