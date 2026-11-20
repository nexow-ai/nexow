import { describe, it, expect } from 'vitest'
import { defineComponent, h, type Component } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { providePanelLife } from '~/composables/ui-chrome/usePanelLife'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import AccountPanel from '~/components/account/AccountPanel.vue'
import CopilotPanel from '~/components/copilot/CopilotPanel.vue'
import ConnectionsPanel from '~/components/connections/ConnectionsPanel.vue'
import LibraryPanel from '~/components/library/LibraryPanel.vue'
import MarketplacePanel from '~/components/marketplace/MarketplacePanel.vue'

// A page of the app shell is the panel's OWN component in page mode. Mounted that
// way, each panel lays itself out for a page: full width, no resize handle, no
// close or maximize, its tabs as a top row — or, for the long forms (Settings,
// Account), a list beside the content. And it shows its content while its side-panel
// flag is closed: a page is on screen whether or not the panel is open on the canvas.

const stubs = {
  SettingsGeneral: true,
  AccountSecurityTab: true,
  SettingsDevices: true,
  SettingsDevice: true,
  ThemesTab: true,
  SettingsPerformance: true,
  UiConfirmModal: true,
  CopilotChatTab: true,
  CopilotHistoryTab: true,
  CopilotSkillsTab: true,
  KwamiBody: true,
  McpConnectButton: true,
  AccountProfileTab: true,
  AccountReputationTab: true,
  AccountUsageTab: true,
  AccountPlansTab: true,
  AccountSignOutModal: true,
  AccountSwitcher: true,
  ConnectionsCatalog: true,
  VenueDetail: true,
  LibraryOnCanvasTab: true,
  LibrarySavedTab: true,
  LibraryAppsTab: true,
  LibraryGroupsTab: true,
  LibraryScreensTab: true,
  LibraryWorkspacesTab: true,
  MarketplaceCatalogue: true,
  MarketplaceStoreView: true,
  MarketplaceLiveFeed: true
}

function asPage(panel: Component, sidenav: boolean) {
  return defineComponent({
    setup() {
      providePanelPage({ sidenav, width: ref(1200) })
      providePanelLife({ settled: ref(true), activated: ref(true) })
      return () => h(panel)
    }
  })
}

const CASES: Array<[string, Component, boolean]> = [
  ['settings', SettingsPanel, true],
  ['account', AccountPanel, true],
  ['copilot', CopilotPanel, false],
  ['connectors', ConnectionsPanel, false],
  ['library', LibraryPanel, false],
  ['marketplace', MarketplacePanel, false]
]

describe('the panels, rendered as pages', () => {
  for (const [id, panel, sidenav] of CASES) {
    it(`${id}: full width, no side-panel chrome, ${sidenav ? 'tabs in a side list' : 'tabs in a row'}`, async () => {
      // Closed on the canvas: the page must not care.
      useSettings().settingsOpen.value = false
      useAccount().accountOpen.value = false
      useCopilotPanel().copilotOpen.value = false
      useConnectionsPanel().connectionsOpen.value = false
      useWidgetLibrary().libraryOpen.value = false
      useMarketplacePanel().marketplaceOpen.value = false

      const wrapper = await mountSuspended(asPage(panel, sidenav), { global: { stubs } })
      const aside = wrapper.find('aside')
      expect(aside.exists(), id).toBe(true)
      expect(aside.classes(), id).toContain('w-full')
      // No pixel width from the side-panel layout, open or closed.
      expect(aside.attributes('style') ?? '', id).not.toMatch(/width/)
      expect(wrapper.find('.panel-page-column').exists(), id).toBe(true)
      // The side panel's title-bar controls are not on a page.
      expect(wrapper.find('header [aria-label*="lose"]').exists(), id).toBe(false)
      expect(wrapper.find('[data-panel-open-page]').exists(), id).toBe(false)
      expect(wrapper.find('header .i-lucide-maximize-2, header [class*="maximize"]').exists(), id).toBe(false)
      // Tabs: a list beside the content, or a row that no longer stretches.
      expect(wrapper.find('.panel-page-sidenav').exists(), id).toBe(sidenav)
      // Marketplace switches Browse / Store from its own header, with no tab row.
      expect(wrapper.find('[data-panel-page-tabs]').exists(), id).toBe(id !== 'marketplace')
    })
  }

  it('as a side panel on the canvas, nothing changes — and it offers its page', async () => {
    useSettings().settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    const aside = wrapper.find('aside')
    expect(aside.classes()).not.toContain('w-full')
    expect(aside.attributes('style')).toMatch(/width/)
    expect(wrapper.find('.panel-page-column').exists()).toBe(false)
    expect(wrapper.find('.panel-page-sidenav').exists()).toBe(false)
    expect(wrapper.find('[data-panel-open-page]').attributes('href')).toBe('/settings')
    useSettings().settingsOpen.value = false
  })
})
