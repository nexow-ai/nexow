// The PWA install prompt in Settings → General. It has three states, and the one
// worth guarding is the middle one: the module is present but the browser has NOT
// fired beforeinstallprompt. There the whole section must disappear rather than
// show an Install button that cannot do anything when tapped.
//
// `$pwa` is a non-configurable getter on the Nuxt app (that is what
// nuxtApp.provide installs) and mocking useNuxtApp wholesale takes app init down,
// so these drive the real injection object instead.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsInstall from '~/components/settings/SettingsInstall.vue'

interface Pwa {
  showInstallPrompt: boolean
  isPWAInstalled: boolean
  install: (...args: unknown[]) => unknown
}

const pwa = () => (useNuxtApp() as unknown as { $pwa: Pwa }).$pwa

const install = vi.fn(async () => {})
let originalInstall: Pwa['install']

beforeEach(() => {
  vi.clearAllMocks()
  const p = pwa()
  originalInstall = p.install
  p.install = install
  p.showInstallPrompt = true
  p.isPWAInstalled = false
})

afterEach(() => {
  const p = pwa()
  p.install = originalInstall
  p.showInstallPrompt = false
  p.isPWAInstalled = false
})

const mount = () => mountSuspended(SettingsInstall)

describe('SettingsInstall', () => {
  it('offers to install when the browser has an install prompt ready', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Install app')
    expect(wrapper.findComponent({ name: 'UButton' }).props('label')).toBe('Install')
  })

  it('installs on click', async () => {
    const wrapper = await mount()
    await wrapper.find('button').trigger('click')

    expect(install).toHaveBeenCalled()
  })

  // Already installed: the section stays as confirmation, but an Install button
  // would offer a second install of the same app.
  it('confirms rather than offering again once installed', async () => {
    pwa().showInstallPrompt = false
    pwa().isPWAInstalled = true
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Nexow is installed on this device.')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  // An Install button with nothing behind it is worse than no section at all: it
  // looks broken when tapped. This is also the state a plain dev build sits in.
  it('hides the whole section when there is nothing to offer', async () => {
    pwa().showInstallPrompt = false
    pwa().isPWAInstalled = false
    const wrapper = await mount()

    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('explains what installing gets you', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('home screen or taskbar')
  })
})
