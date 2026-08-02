// The PWA install prompt in Settings → General. It has three states and the
// interesting one is the third: the browser has not fired beforeinstallprompt (or
// PWA support is absent entirely), in which case the whole section must be gone
// rather than showing an Install button that cannot do anything.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsInstall from '~/components/settings/SettingsInstall.vue'

interface Pwa {
  showInstallPrompt?: boolean
  isPWAInstalled?: boolean
  install: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { pwa: null as Pwa | null, install: vi.fn(async () => {}) }
}))

// `useNuxtApp` cannot be replaced wholesale — Nuxt's own init goes through it —
// so the injection is redefined on the live app. It arrives as a getter (that is
// what nuxtApp.provide installs), hence defineProperty rather than assignment.
function setPwa(pwa: Pwa | null) {
  state.pwa = pwa
  Object.defineProperty(useNuxtApp(), '$pwa', {
    get: () => state.pwa ?? undefined,
    configurable: true
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  setPwa({ showInstallPrompt: true, isPWAInstalled: false, install: state.install })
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

    expect(state.install).toHaveBeenCalled()
  })

  // Already installed: the section stays as confirmation, but the button would be
  // a second install of the same app.
  it('confirms rather than offering again once installed', async () => {
    setPwa({ showInstallPrompt: false, isPWAInstalled: true, install: state.install })
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Nexow is installed on this device.')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  // An Install button with nothing behind it is worse than no section: it looks
  // broken when tapped.
  it('hides the whole section when there is nothing to offer', async () => {
    setPwa({ showInstallPrompt: false, isPWAInstalled: false, install: state.install })
    const wrapper = await mount()

    expect(wrapper.find('section').exists()).toBe(false)
  })

  // Dev without devOptions, or any build with the module absent.
  it('hides the whole section where PWA support is absent', async () => {
    setPwa(null)
    const wrapper = await mount()

    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('explains what installing gets you', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('home screen or taskbar')
  })
})
