// Which native app to offer THIS visitor, from Settings → This device.
//
// Nexow ships three ways besides the web: the installable PWA (SettingsInstall), the
// mobile app (Flutter: App Store / Google Play) and the native desktop app (desktop/).
// A phone is offered its store; a computer is offered the desktop download for its OS.
// Nobody is offered the app they are already in.
//
// The links are deploy configuration (runtimeConfig.public, NUXT_PUBLIC_* env), not
// code: a store listing or a download host can change without a release. A missing link
// never becomes a button that goes nowhere: the card says it isn't available yet.
//
// Pure (no window access) so every platform is unit-testable; useNativeAppOffer reads
// the real navigator and runtime config.

export type DesktopOs = 'mac' | 'windows' | 'linux'

export interface NativeAppLinks {
  appStoreUrl: string
  playStoreUrl: string
  /** A downloads page, used for any OS without its own link (and for unknown OSes). */
  desktopDownloadUrl: string
  desktopDownloadUrlMac: string
  desktopDownloadUrlWindows: string
  desktopDownloadUrlLinux: string
}

export interface DeviceInfo {
  userAgent: string
  platform: string
  maxTouchPoints: number
  /** Running inside the mobile app's WebView (window.flutter_inappwebview). */
  inMobileApp: boolean
  /** Running inside the desktop app's window (window.__NEXOW_DESKTOP__, set by desktop/). */
  inDesktopApp?: boolean
}

export type NativeAppOffer =
  | { kind: 'mobile'; store: 'appStore' | 'playStore'; url: string | null }
  | { kind: 'desktop'; os: DesktopOs | null; url: string | null }

const link = (url: string | undefined | null): string | null => {
  const trimmed = (url ?? '').trim()
  if (!/^https:\/\//i.test(trimmed)) return null
  // A template value pasted as-is (".../app/id<id>") or with stray spaces is not a link:
  // treat it as unconfigured rather than ship a button to a broken page.
  if (/[<>\s]/.test(trimmed)) return null
  return trimmed
}

/** iPhone, iPod, or an iPad (iPadOS 13+ reports itself as a Mac with touch). */
function isAppleMobile(d: DeviceInfo): boolean {
  if (/iPad|iPhone|iPod/.test(d.userAgent)) return true
  return d.platform === 'MacIntel' && d.maxTouchPoints > 1
}

/** The desktop OS from the user agent, or null when it is not one we build for. */
export function desktopOs(userAgent: string): DesktopOs | null {
  if (/CrOS/.test(userAgent)) return null
  if (/Windows NT|Win64|Win32/.test(userAgent)) return 'windows'
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'mac'
  if (/Linux|X11/.test(userAgent) && !/Android/.test(userAgent)) return 'linux'
  return null
}

/** The native app to offer this device, or null for none. */
export function nativeAppOffer(device: DeviceInfo, links: NativeAppLinks): NativeAppOffer | null {
  if (device.inMobileApp || device.inDesktopApp) return null
  if (isAppleMobile(device)) return { kind: 'mobile', store: 'appStore', url: link(links.appStoreUrl) }
  if (/Android/.test(device.userAgent)) return { kind: 'mobile', store: 'playStore', url: link(links.playStoreUrl) }
  // Another phone OS (KaiOS, a feature phone browser...): neither store, nor a desktop.
  if (/Mobi/.test(device.userAgent)) return null

  const os = desktopOs(device.userAgent)
  // A computer we have no build for (ChromeOS...): only worth a card if there is a
  // downloads page to send it to.
  if (!os && !link(links.desktopDownloadUrl)) return null
  const perOs = os === 'mac'
    ? links.desktopDownloadUrlMac
    : os === 'windows'
      ? links.desktopDownloadUrlWindows
      : os === 'linux'
        ? links.desktopDownloadUrlLinux
        : ''
  return { kind: 'desktop', os, url: link(perOs) ?? link(links.desktopDownloadUrl) }
}
