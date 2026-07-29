import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsPanel from '~/components/settings/SettingsPanel.vue'
import { useSettings } from '~/composables/settings/useSettings'

// The tab bodies have their own suites; stub them so this suite covers the
// panel's header, tab bar and open/close chrome.
const stubs = {
  SettingsGeneral: true,
  AccountSecurityTab: true,
  SettingsDevices: true,
  UiConfirmModal: true
}

/** The tab bar's button whose aria-label matches (fill mode renders icon-only tabs). */
function tabButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) {
  const btn = wrapper.find(`button[aria-label="${label}"]`)
  if (!btn.exists()) throw new Error(`tab button "${label}" not found`)
  return btn
}

describe('SettingsPanel', () => {
  it('renders the settings header and every tab', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.text()).toContain('Settings')
    for (const label of ['General', 'Shortcuts', 'Security', 'Devices']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
  })

  it('mounts the Devices body only once its tab has been opened', async () => {
    // Unlike its v-show siblings it loads the device ledger and goes live on
    // mount, so a tab nobody has opened must not pull that.
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsDevices' }).exists()).toBe(false)
    await tabButton(wrapper, 'Devices').trigger('click')
    expect(wrapper.findComponent({ name: 'SettingsDevices' }).exists()).toBe(true)
  })

  it('has no Usage tab — AI accounting moved to Account → Usage', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.find('button[aria-label="Usage"]').exists()).toBe(false)
  })

  it('keeps the general body mounted (v-show tabs)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    expect(wrapper.findComponent({ name: 'SettingsGeneral' }).exists()).toBe(true)
  })

  it('shows the Security tab (sign-in and two-factor sections)', async () => {
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs: { ...stubs, AccountSecurityTab: false } } })
    expect(tabButton(wrapper, 'Security').exists()).toBe(true)
    await tabButton(wrapper, 'Security').trigger('click')
    expect(wrapper.text()).toContain('Two-factor authentication')
    expect(wrapper.text()).toContain('Signing in')
  })

  it('the close button collapses the panel', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close settings"]').trigger('click')
    expect(settingsOpen.value).toBe(false)
  })
})
