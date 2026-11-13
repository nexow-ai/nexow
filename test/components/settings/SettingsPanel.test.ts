import { describe, it, expect, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import { useSettings } from '~/composables/settings/useSettings'
import { useThemesPanel } from '~/composables/ui-chrome/useThemesPanel'
import { useMonitorPanel } from '~/composables/ui-chrome/useMonitorPanel'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { FIXED_SHORTCUTS, SHORTCUT_DEFS, SHORTCUT_GROUPS } from '~/composables/shortcuts/useShortcutConfig'

// The tab bodies have their own suites; stub them so this suite covers the
// panel's header, tab bar and open/close chrome.
const stubs = {
  SettingsGeneral: true,
  AccountSecurityTab: true,
  SettingsDevices: true,
  ThemesTab: true,
  SettingsPerformance: true,
  UiConfirmModal: true
}

/** The tab bar's button whose aria-label matches (fill mode renders icon-only tabs). */
function tabButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) {
  const btn = wrapper.find(`button[aria-label="${label}"]`)
  if (!btn.exists()) throw new Error(`tab button "${label}" not found`)
  return btn
}

describe('SettingsPanel', () => {
  afterEach(() => {
    const { settingsOpen, settingsTab } = useSettings()
    settingsOpen.value = false
    settingsTab.value = 'general'
  })

  it('renders the settings header and every tab', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.text()).toContain('Settings')
    for (const label of ['General', 'Themes', 'Shortcuts', 'Performance', 'Security', 'Devices']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  it('mounts the Devices body only once its tab has been opened', async () => {
    // Unlike its v-show siblings it loads the device ledger and goes live on
    // mount, so a tab nobody has opened must not pull that.
    useSettings().settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsDevices' }).exists()).toBe(false)
    await tabButton(wrapper, 'Devices').trigger('click')
    expect(wrapper.findComponent({ name: 'SettingsDevices' }).exists()).toBe(true)
  })

  // Themes was a top-level panel until 2026-11-01. The library + editor is its own
  // suite (ThemeList / ThemeEditor); this protects how Settings HOSTS it.
  describe('Themes tab', () => {
    it('mounts the library + editor only once its tab has been opened', async () => {
      useSettings().settingsTab.value = 'general'
      useSettings().settingsOpen.value = true
      const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
      expect(wrapper.findComponent({ name: 'ThemesTab' }).exists()).toBe(false)
      await tabButton(wrapper, 'Themes').trigger('click')
      expect(wrapper.findComponent({ name: 'ThemesTab' }).exists()).toBe(true)
    })

    // The marketplace shelves widgets only (2026-11-02), so there is no Themes shelf
    // for the title bar to point at — a button there would land on widgets.
    it('does not point at a marketplace Themes shelf any more', async () => {
      const { settingsOpen, settingsTab } = useSettings()
      settingsOpen.value = true
      settingsTab.value = 'themes'
      const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
      expect(wrapper.find('header button[aria-label="Browse themes in the Marketplace"]').exists()).toBe(false)
    })

    it('openThemes opens Settings on Themes; closing it spares other tabs', () => {
      const { settingsOpen, settingsTab } = useSettings()
      const { themesOpen, openThemes } = useThemesPanel()
      settingsOpen.value = false
      settingsTab.value = 'general'
      openThemes()
      expect(settingsOpen.value).toBe(true)
      expect(settingsTab.value).toBe('themes')
      expect(themesOpen.value).toBe(true)

      settingsTab.value = 'shortcuts'
      themesOpen.value = false
      expect(settingsOpen.value).toBe(true)

      settingsTab.value = 'themes'
      themesOpen.value = false
      expect(settingsOpen.value).toBe(false)
      settingsTab.value = 'general'
    })
  })

  it('puts Performance right after Shortcuts, as the last tab', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    const labels = wrapper.findAll('button[aria-label]')
      .filter((b) => !b.element.closest('[aria-hidden="true"]'))
      .map((b) => b.attributes('aria-label'))
    const shortcuts = labels.indexOf('Shortcuts')
    expect(shortcuts).toBeGreaterThan(-1)
    expect(labels[shortcuts + 1]).toBe('Performance')
    for (const tab of ['General', 'Themes', 'Security', 'This device', 'Devices']) {
      expect(labels.indexOf(tab), tab).toBeLessThan(shortcuts)
    }
  })

  // Performance was the top-level Monitor panel until 2026-11-02. Its bodies have
  // their own suites (SettingsPerformance / MonitorBody / MonitorBackendsTab); this
  // protects how Settings HOSTS it: the sampler and the Realtime channel must only
  // exist while Settings is open ON this tab.
  describe('Performance tab', () => {
    it('mounts its body only while Settings is open on it', async () => {
      const { settingsOpen, settingsTab } = useSettings()
      settingsOpen.value = true
      settingsTab.value = 'general'
      const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
      const body = () => wrapper.findComponent({ name: 'SettingsPerformance' }).exists()
      expect(body()).toBe(false)

      await tabButton(wrapper, 'Performance').trigger('click')
      expect(settingsTab.value).toBe('performance')
      expect(body()).toBe(true)

      // Unlike Themes / Devices it is NOT kept mounted once seen.
      await tabButton(wrapper, 'Shortcuts').trigger('click')
      expect(body()).toBe(false)

      settingsTab.value = 'performance'
      await nextTick()
      expect(body()).toBe(true)
      settingsOpen.value = false
      await nextTick()
      expect(body()).toBe(false)
      settingsTab.value = 'general'
    })

    it('openMonitor opens Settings on Performance; closing it spares other tabs', () => {
      const { settingsOpen, settingsTab } = useSettings()
      const { monitorOpen, monitorTab, openMonitor } = useMonitorPanel()
      settingsOpen.value = false
      settingsTab.value = 'general'
      monitorTab.value = 'overview'
      openMonitor('backends')
      expect(settingsOpen.value).toBe(true)
      expect(settingsTab.value).toBe('performance')
      expect(monitorTab.value).toBe('backends')
      expect(monitorOpen.value).toBe(true)

      settingsTab.value = 'shortcuts'
      expect(monitorOpen.value).toBe(false)
      monitorOpen.value = false
      expect(settingsOpen.value).toBe(true)

      settingsTab.value = 'performance'
      monitorOpen.value = false
      expect(settingsOpen.value).toBe(false)

      monitorOpen.value = true
      expect(settingsOpen.value).toBe(true)
      expect(settingsTab.value).toBe('performance')
      settingsOpen.value = false
      settingsTab.value = 'general'
      monitorTab.value = 'overview'
    })
  })

  it('has no Usage tab — AI accounting moved to Account → Usage', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.find('button[aria-label="Usage"]').exists()).toBe(false)
  })

  it('keeps the general body mounted (v-show tabs)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsGeneral' }).exists()).toBe(true)
  })

  it('shows the Security tab body when selected', async () => {
    useSettings().settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(tabButton(wrapper, 'Security').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'AccountSecurityTab' }).exists()).toBe(false)
    await tabButton(wrapper, 'Security').trigger('click')
    expect(wrapper.findComponent({ name: 'AccountSecurityTab' }).exists()).toBe(true)
  })

  // The stack warms this panel in the background. A persisted tab preference must not
  // mount (and load) a lazy tab for a panel nobody has opened — only the open does.
  it('mounts a remembered lazy tab only once the panel is opened', async () => {
    const { settingsOpen, settingsTab } = useSettings()
    settingsTab.value = 'security'
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'AccountSecurityTab' }).exists()).toBe(false)
    settingsOpen.value = true
    await nextTick()
    expect(wrapper.findComponent({ name: 'AccountSecurityTab' }).exists()).toBe(true)
  })

  it('lists every recordable and fixed shortcut on the Shortcuts tab', async () => {
    const { settingsOpen, settingsTab } = useSettings()
    settingsOpen.value = true
    settingsTab.value = 'shortcuts'
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    const text = wrapper.text()

    for (const def of SHORTCUT_DEFS) {
      expect(text, def.id).toContain(def.label)
    }
    for (const fixed of FIXED_SHORTCUTS) {
      expect(text, fixed.key).toContain(fixed.label)
    }
    for (const group of SHORTCUT_GROUPS) {
      expect(text, group).toContain(group)
    }
  })

  it('the close button collapses the panel', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close settings"]').trigger('click')
    expect(settingsOpen.value).toBe(false)
  })
})
