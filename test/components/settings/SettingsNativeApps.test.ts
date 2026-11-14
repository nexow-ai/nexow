// The native-app card in Settings → This device: a phone is sent to its store, a
// computer to the desktop download for its OS, and the mobile app's own WebView gets
// no card at all. The invariant worth guarding is the same as the PWA card's: a missing
// link renders a "not available yet" line, never a button that goes nowhere.
//
// The platform matrix itself is unit-tested in test/native/nativeApps.test.ts; these
// check the card renders what the offer says.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import SettingsNativeApps from '~/components/settings/SettingsNativeApps.vue'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
}

const LINK_KEYS = [
  'appStoreUrl',
  'playStoreUrl',
  'desktopDownloadUrl',
  'desktopDownloadUrlMac',
  'desktopDownloadUrlWindows',
  'desktopDownloadUrlLinux'
] as const
type Links = Partial<Record<(typeof LINK_KEYS)[number], string>>

const publicConfig = () => useRuntimeConfig().public as unknown as Record<string, string>
let saved: Record<string, string> = {}
let wrapper: Awaited<ReturnType<typeof mountSuspended>> | undefined

beforeEach(() => {
  saved = Object.fromEntries(LINK_KEYS.map((k) => [k, publicConfig()[k] ?? '']))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  for (const k of LINK_KEYS) publicConfig()[k] = saved[k] ?? ''
  delete (window as unknown as Record<string, unknown>).flutter_inappwebview
  delete (window as unknown as Record<string, unknown>).__NEXOW_DESKTOP__
  vi.restoreAllMocks()
})

async function mount(userAgent: string, links: Links = {}) {
  for (const k of LINK_KEYS) publicConfig()[k] = links[k] ?? ''
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(/Mac/.test(userAgent) ? 'MacIntel' : 'Linux x86_64')
  wrapper = await mountSuspended(SettingsNativeApps)
  await nextTick()
  return wrapper
}

describe('SettingsNativeApps', () => {
  it('sends an iPhone to the App Store', async () => {
    const w = await mount(UA.iphone, { appStoreUrl: 'https://apps.apple.com/app/id1' })
    expect(w.text()).toContain('Get the Nexow app')
    const link = w.find('a')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe('https://apps.apple.com/app/id1')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.text()).toContain('Download on the App Store')
  })

  it('says Google Play is coming, with no button, when the Play link is not configured', async () => {
    const w = await mount(UA.android)
    expect(w.text()).toContain('Get the Nexow app')
    expect(w.text()).toContain('Coming soon to Google Play.')
    expect(w.find('a').exists()).toBe(false)
    expect(w.find('button').exists()).toBe(false)
  })

  it('offers a Mac the desktop download for macOS', async () => {
    const w = await mount(UA.mac, { desktopDownloadUrlMac: 'https://downloads.example/Nexow.dmg' })
    expect(w.text()).toContain('Nexow for desktop')
    const link = w.find('a')
    expect(link.attributes('href')).toBe('https://downloads.example/Nexow.dmg')
    expect(link.text()).toContain('Download for macOS')
  })

  it('shows nothing inside the desktop app itself', async () => {
    ;(window as unknown as Record<string, unknown>).__NEXOW_DESKTOP__ = { version: '0.1.0' }
    const w = await mount(UA.mac, { desktopDownloadUrlMac: 'https://downloads.example/Nexow.dmg' })
    expect(w.find('section').exists()).toBe(false)
  })

  it('shows nothing inside the mobile app itself', async () => {
    ;(window as unknown as Record<string, unknown>).flutter_inappwebview = {}
    const w = await mount(UA.android, { playStoreUrl: 'https://play.google.com/store/apps/details?id=ai.nexow.app' })
    expect(w.find('section').exists()).toBe(false)
  })
})
