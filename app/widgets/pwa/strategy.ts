// How a widget gets installed on the device in front of you.
//
// Browsers disagree completely here, so every "what do we do on X" answer lives in this one
// pure table. A later install API (navigator.install, the <install> element, both origin
// trials as of 2026) would be one new strategy kind here, with no change to the screens that
// already handle "prompt".

export type InstallOs = 'ios' | 'android' | 'mac' | 'desktop'
export type InstallBrowser = 'safari' | 'chromium' | 'firefox' | 'other'

export interface InstallContext {
  os: InstallOs
  browser: InstallBrowser
  /** A webview inside another app (TikTok, Instagram…), which can't install anything. */
  inApp: boolean
  /** Running inside an installed app window, usually Nexow's own. */
  standalone: boolean
  /** Safari 26 moved Share behind the ••• menu, and the steps have to say so. */
  safariMajor: number | null
  /**
   * Which iOS browser, when it isn't Safari. Every iOS browser adds to the Home Screen since
   * 16.4, but from its own Share button, and Chrome keeps that in its address bar.
   */
  iosBrowser?: 'chrome' | 'other'
  /** iOS version from the user agent as major * 100 + minor, which iOS 26 freezes at 18.6. */
  iosVersion?: number | null
}

export type IosBrowser = 'safari' | 'chrome' | 'other'

export type InstallStrategy =
  /** The browser's own install prompt, on the install page in a new window. */
  | { kind: 'prompt'; surface: 'popup' | 'tab' }
  /** From inside installed Nexow on Android: leave for Chrome, where the prompt can fire. */
  | { kind: 'android-intent' }
  | { kind: 'ios-steps'; shareInMenu: boolean; browser: IosBrowser }
  | { kind: 'mac-safari-steps' }
  | { kind: 'firefox-android-steps' }
  /** Nothing can install from here, but this device's browser could. */
  | { kind: 'open-in-browser'; browser: 'safari' | 'default' }
  /** This browser has no way to install apps at all. */
  | { kind: 'use-another-browser' }

const IN_APP_BROWSERS = /FBAN|FBAV|FB_IAB|Instagram|TikTok|musical_ly|BytedanceWebview|MicroMessenger|Snapchat|LinkedInApp|Line\/|Pinterest|Twitter|; wv\)/i

export function readInstallContext(
  userAgent: string,
  device: { maxTouchPoints?: number; standalone?: boolean } = {}
): InstallContext {
  // iPadOS 13+ reports itself as a Mac, and the touch points give it away.
  const isIos = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && (device.maxTouchPoints ?? 0) > 1)
  const os: InstallOs = isIos ? 'ios' : /Android/.test(userAgent) ? 'android' : /Macintosh/.test(userAgent) ? 'mac' : 'desktop'
  const browser: InstallBrowser = /Firefox|FxiOS/.test(userAgent)
    ? 'firefox'
    : /Chrome|CriOS|Chromium|Edg|SamsungBrowser|OPR/.test(userAgent)
      ? 'chromium'
      : /Safari/.test(userAgent)
        ? 'safari'
        : 'other'
  const version = browser === 'safari' ? /Version\/(\d+)/.exec(userAgent) : null
  const iosBrowser = os !== 'ios' ? undefined : /CriOS\//.test(userAgent) ? 'chrome' : /FxiOS\/|EdgiOS\/|OPiOS\/|GSA\/|DuckDuckGo\//.test(userAgent) ? 'other' : undefined
  const iosVersion = os === 'ios' ? /OS (\d+)_(\d+)/.exec(userAgent) : null
  return {
    os,
    browser,
    inApp: IN_APP_BROWSERS.test(userAgent),
    standalone: !!device.standalone,
    safariMajor: version ? Number(version[1]) : null,
    ...(iosBrowser ? { iosBrowser } : {}),
    ...(os === 'ios' ? { iosVersion: iosVersion ? Number(iosVersion[1]) * 100 + Number(iosVersion[2]) : null } : {})
  }
}

export function installStrategy(context: InstallContext): InstallStrategy {
  const { os, browser, inApp, standalone, safariMajor } = context
  if (inApp) return { kind: 'open-in-browser', browser: os === 'ios' ? 'safari' : 'default' }
  if (standalone) {
    if (os === 'ios') return { kind: 'open-in-browser', browser: 'safari' }
    if (os === 'android') return { kind: 'android-intent' }
    // A plain new window leaves the app for a real browser tab. Asking for a popup here
    // could open a small app-owned window, where no install prompt fires.
    return { kind: 'prompt', surface: 'tab' }
  }
  if (os === 'ios') {
    const iosBrowser = context.iosBrowser ?? 'safari'
    // Before 16.4 only Safari could add to the Home Screen.
    if (iosBrowser !== 'safari' && context.iosVersion && context.iosVersion < 1604) return { kind: 'open-in-browser', browser: 'safari' }
    return { kind: 'ios-steps', shareInMenu: iosBrowser === 'safari' && (safariMajor ?? 0) >= 26, browser: iosBrowser }
  }
  if (os === 'android') return browser === 'firefox' ? { kind: 'firefox-android-steps' } : { kind: 'prompt', surface: 'tab' }
  if (os === 'mac' && browser === 'safari') return { kind: 'mac-safari-steps' }
  if (browser === 'firefox') return { kind: 'use-another-browser' }
  return { kind: 'prompt', surface: 'popup' }
}

/**
 * An Android link that opens in Chrome explicitly, because a plain https link to this site
 * could be caught by installed Nexow. Falls back to the plain URL if Chrome isn't there.
 *
 * Everything in the link's fragment has to travel in the query on this path: the fragment of
 * an intent: URL is the intent itself, so anything already in it would be lost.
 */
export function androidChromeIntent(url: string): string {
  const parsed = new URL(url)
  for (const [key, value] of new URLSearchParams(parsed.hash.slice(1))) parsed.searchParams.set(key, value)
  parsed.hash = ''
  const target = `${parsed.host}${parsed.pathname}${parsed.search}`
  return `intent://${target}#Intent;scheme=${parsed.protocol.replace(':', '')};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(parsed.toString())};end`
}
