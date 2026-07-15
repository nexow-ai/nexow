import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import { useSettings } from '~/composables/settings/useSettings'

// The tab bodies have their own suites; stub them so this suite covers the
// panel's header, tab bar and open/close chrome.
const stubs = {
  SettingsGeneral: true,
  AccountUsageTab: true,
  AccountSecurityTab: true,
  UiConfirmModal: true
}

/** The tab bar's button whose aria-label matches (fill mode renders icon-only tabs). */
function tabButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) {
  const btn = wrapper.find(`button[aria-label="${label}"]`)
  if (!btn.exists()) throw new Error(`tab button "${label}" not found`)
  return btn
}

describe('SettingsPanel', () => {
  it('renders the settings header and all four tabs', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.text()).toContain('Settings')
    for (const label of ['General', 'Shortcuts', 'Usage', 'Security']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  it('keeps the general body mounted (v-show tabs)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsGeneral' }).exists()).toBe(true)
  })

  it('switches to the Usage tab and shows the empty usage history', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs: { ...stubs, AccountUsageTab: false } } })
    await tabButton(wrapper, 'Usage').trigger('click')
    // Fresh DB -> no events; the IndexedDB load is async, so poll for the result.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No AI usage yet'))
  })

  it('shows the Security tab (privacy section + change password)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs: { ...stubs, AccountSecurityTab: false } } })
    expect(tabButton(wrapper, 'Security').exists()).toBe(true)
    await tabButton(wrapper, 'Security').trigger('click')
    expect(wrapper.text()).toContain('Change password')
  })

  it('the close button collapses the panel', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close settings"]').trigger('click')
    expect(settingsOpen.value).toBe(false)
  })
})
