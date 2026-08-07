// The PWA install banner in Settings → This device. It has three states, and the
// one worth guarding is the middle one: the module is present but the browser has
// NOT fired beforeinstallprompt (iOS Safari, Firefox). There the card must still be
// on screen — installing is what unlocks push on iOS — but explain the manual route
// instead of showing an Install button that cannot do anything when tapped.
//
// `$pwa` is a non-configurable getter on the Nuxt app (that is what
// nuxtApp.provide installs) and mocking useNuxtApp wholesale takes app init down,
// so these drive the real injection object instead.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import SettingsInstall from '~/components/settings/SettingsInstall.vue'

interface Pwa {
  showInstallPrompt: boolean
  isPWAInstalled: boolean
  install: (...args: unknown[]) => unknown
}

const pwa = () => (useNuxtApp() as unknown as { $pwa: Pwa }).$pwa

const install = vi.fn(async () => {})
let originalInstall: Pwa['install']

const fetchMock = vi.fn(async () => ({ ok: true }))

beforeEach(() => {
  vi.clearAllMocks()
  const p = pwa()
  originalInstall = p.install
  p.install = install
  p.showInstallPrompt = true
  p.isPWAInstalled = false
  ;(globalThis as Record<string, unknown>).$fetch = fetchMock
})

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | undefined

afterEach(() => {
  // Watchers on the shared $pwa singleton outlive an unmounted-but-not-torn-down
  // wrapper — leaving one mounted across tests makes a LATER test's isPWAInstalled
  // flip fire every earlier test's install() call too.
  wrapper?.unmount()
  wrapper = undefined
  const p = pwa()
  p.install = originalInstall
  p.showInstallPrompt = false
  p.isPWAInstalled = false
})

const mount = async () => {
  wrapper = await mountSuspended(SettingsInstall)
  return wrapper
}

describe('SettingsInstall', () => {
  it('offers to install when the browser has an install prompt ready', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Install Nexow')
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

  // An Install button with nothing behind it looks broken when tapped, so the
  // browsers with no install prompt get the manual steps instead — but they do get
  // the card, since these are the browsers whose users most need to install.
  it('explains the manual route when the browser has no install prompt', async () => {
    pwa().showInstallPrompt = false
    pwa().isPWAInstalled = false
    const wrapper = await mount()

    expect(wrapper.find('section').exists()).toBe(true)
    expect(wrapper.text()).toContain('Install app')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('explains what installing gets you', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('home screen or taskbar')
  })

  // The DB ledger counts CONFIRMED installs — the browser's own 'appinstalled'
  // event, mirrored here by isPWAInstalled flipping true — not clicks, which the
  // user can still cancel out of.
  it('records a confirmed install once isPWAInstalled flips true', async () => {
    await mount()
    expect(fetchMock).not.toHaveBeenCalled()

    pwa().isPWAInstalled = true
    await nextTick()

    expect(fetchMock).toHaveBeenCalledWith('/api/pwa/install', expect.objectContaining({ method: 'POST' }))
  })

  // A page load where the app was ALREADY installed before mount must not record a
  // fresh install every time the tab opens — only genuine install transitions count.
  it('does not record an install just from mounting already-installed', async () => {
    pwa().showInstallPrompt = false
    pwa().isPWAInstalled = true
    await mount()
    await nextTick()

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
