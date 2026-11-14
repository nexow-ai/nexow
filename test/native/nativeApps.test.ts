// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { desktopOs, nativeAppOffer, type DeviceInfo, type NativeAppLinks } from '~/native/nativeApps'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  chromeos: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  kaios: 'Mozilla/5.0 (Mobile; LYF/F300B/LYF-F300B-001-01-15-130718-i; rv:48.0) Gecko/48.0 Firefox/48.0 KAIOS/2.5'
}

const device = (userAgent: string, over: Partial<DeviceInfo> = {}): DeviceInfo => ({
  userAgent,
  platform: /Mac/.test(userAgent) ? 'MacIntel' : /Win/.test(userAgent) ? 'Win32' : 'Linux x86_64',
  maxTouchPoints: 0,
  inMobileApp: false,
  ...over
})

const ALL: NativeAppLinks = {
  appStoreUrl: 'https://apps.apple.com/app/id1',
  playStoreUrl: 'https://play.google.com/store/apps/details?id=ai.nexow.app',
  desktopDownloadUrl: 'https://downloads.example/nexow',
  desktopDownloadUrlMac: 'https://downloads.example/nexow.dmg',
  desktopDownloadUrlWindows: 'https://downloads.example/nexow.msi',
  desktopDownloadUrlLinux: 'https://downloads.example/nexow.AppImage'
}
const NONE: NativeAppLinks = {
  appStoreUrl: '',
  playStoreUrl: '',
  desktopDownloadUrl: '',
  desktopDownloadUrlMac: '',
  desktopDownloadUrlWindows: '',
  desktopDownloadUrlLinux: ''
}

describe('nativeAppOffer', () => {
  it('sends an iPhone to the App Store and an Android phone to Google Play', () => {
    expect(nativeAppOffer(device(UA.iphone), ALL)).toEqual({ kind: 'mobile', store: 'appStore', url: ALL.appStoreUrl })
    expect(nativeAppOffer(device(UA.android), ALL)).toEqual({ kind: 'mobile', store: 'playStore', url: ALL.playStoreUrl })
  })

  it('treats an iPad in desktop mode (reports as a Mac, has touch) as an iPad, and an Android tablet as Android', () => {
    expect(nativeAppOffer(device(UA.ipadDesktopMode, { maxTouchPoints: 5 }), ALL)).toMatchObject({ kind: 'mobile', store: 'appStore' })
    expect(nativeAppOffer(device(UA.androidTablet), ALL)).toMatchObject({ kind: 'mobile', store: 'playStore' })
  })

  it('offers each computer its own OS build', () => {
    expect(nativeAppOffer(device(UA.mac), ALL)).toEqual({ kind: 'desktop', os: 'mac', url: ALL.desktopDownloadUrlMac })
    expect(nativeAppOffer(device(UA.windows), ALL)).toEqual({ kind: 'desktop', os: 'windows', url: ALL.desktopDownloadUrlWindows })
    expect(nativeAppOffer(device(UA.linux), ALL)).toEqual({ kind: 'desktop', os: 'linux', url: ALL.desktopDownloadUrlLinux })
  })

  it('falls back to the downloads page when an OS has no build of its own', () => {
    const pageOnly = { ...NONE, desktopDownloadUrl: ALL.desktopDownloadUrl }
    expect(nativeAppOffer(device(UA.windows), pageOnly)).toEqual({ kind: 'desktop', os: 'windows', url: ALL.desktopDownloadUrl })
    expect(nativeAppOffer(device(UA.chromeos), pageOnly)).toEqual({ kind: 'desktop', os: null, url: ALL.desktopDownloadUrl })
  })

  it('never invents a link: no URL configured means url null, so the card says "not yet"', () => {
    expect(nativeAppOffer(device(UA.iphone), NONE)).toEqual({ kind: 'mobile', store: 'appStore', url: null })
    expect(nativeAppOffer(device(UA.mac), NONE)).toEqual({ kind: 'desktop', os: 'mac', url: null })
  })

  it('ignores anything that is not an https URL', () => {
    const bad = { ...NONE, appStoreUrl: 'javascript:alert(1)', desktopDownloadUrlMac: 'http://plain.example/x.dmg' }
    expect(nativeAppOffer(device(UA.iphone), bad)).toMatchObject({ url: null })
    expect(nativeAppOffer(device(UA.mac), bad)).toMatchObject({ url: null })
  })

  it('treats a template value pasted as-is as unconfigured, not as a link', () => {
    const template = { ...NONE, appStoreUrl: 'https://apps.apple.com/app/id<id>', playStoreUrl: 'https://play.google.com/store/apps/details?id=<package>' }
    expect(nativeAppOffer(device(UA.iphone), template)).toMatchObject({ url: null })
    expect(nativeAppOffer(device(UA.android), template)).toMatchObject({ url: null })
  })

  it('accepts the store home pages used as placeholders until the listings are public', () => {
    const placeholders = { ...NONE, appStoreUrl: 'https://apps.apple.com/', playStoreUrl: 'https://play.google.com/store/apps' }
    expect(nativeAppOffer(device(UA.iphone), placeholders)).toMatchObject({ url: 'https://apps.apple.com/' })
    expect(nativeAppOffer(device(UA.android), placeholders)).toMatchObject({ url: 'https://play.google.com/store/apps' })
  })

  it('offers nothing inside the mobile app, on other phone OSes, or to a computer we cannot serve', () => {
    expect(nativeAppOffer(device(UA.android, { inMobileApp: true }), ALL)).toBeNull()
    expect(nativeAppOffer(device(UA.mac, { inDesktopApp: true }), ALL)).toBeNull()
    expect(nativeAppOffer(device(UA.linux, { inDesktopApp: true }), ALL)).toBeNull()
    expect(nativeAppOffer(device(UA.iphone, { inMobileApp: true }), ALL)).toBeNull()
    expect(nativeAppOffer(device(UA.kaios), ALL)).toBeNull()
    expect(nativeAppOffer(device(UA.chromeos), NONE)).toBeNull()
  })
})

describe('desktopOs', () => {
  it('reads the OS from the user agent', () => {
    expect(desktopOs(UA.mac)).toBe('mac')
    expect(desktopOs(UA.windows)).toBe('windows')
    expect(desktopOs(UA.linux)).toBe('linux')
    expect(desktopOs(UA.chromeos)).toBeNull()
    expect(desktopOs(UA.android)).toBeNull()
  })
})
