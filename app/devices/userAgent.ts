// "What is this device?" — from the user-agent string and, where the browser offers
// them, the User-Agent Client Hints.
//
// Pure functions over a string so the whole table of "which UA means what" is unit
// tested rather than discovered in production. Nothing here is a security control:
// a UA is self-reported and always has been. It's a LABEL, so that a person looking
// at four rows can tell which one is their phone. The facts that matter for
// deciding whether a session is theirs — IP, location, timestamps — are derived
// server-side and never come from here.
//
// Deliberately not a UA-parsing library: the full set is megabytes of regexes for
// crawler and set-top-box coverage this never needs, and it would ship to every
// client. Six families and a version number is the whole requirement.

import type { DevicePlatform, DeviceType } from './deviceContract'

export interface ParsedUserAgent {
  platform: DevicePlatform
  deviceType: DeviceType
  osVersion: string | null
  browser: string | null
  browserVersion: string | null
}

/** First capture group of the first pattern that matches, else null. */
function firstMatch(ua: string, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const m = re.exec(ua)
    if (m?.[1]) return m[1].replace(/_/g, '.')
  }
  return null
}

/**
 * OS family. Order matters: Android and Chrome OS both say "Linux", iPadOS says
 * "Macintosh", and Windows Phone says "Windows" — so the specific tests must run
 * before the general ones.
 */
export function detectPlatform(ua: string, touchPoints = 0): DevicePlatform {
  if (/\bAndroid\b/i.test(ua)) return 'android'
  if (/\b(iPhone|iPad|iPod)\b/i.test(ua)) return 'ios'
  if (/\bCrOS\b/.test(ua)) return 'chromeos'
  if (/\bWindows\b/i.test(ua)) return 'windows'
  // iPadOS 13+ ships the desktop Safari UA verbatim. The only tell from JS is that
  // a "Mac" reports touch points — Apple's own recommended sniff.
  if (/\b(Macintosh|Mac OS X)\b/i.test(ua)) return touchPoints > 1 ? 'ios' : 'macos'
  if (/\b(Linux|X11|FreeBSD|OpenBSD)\b/i.test(ua)) return 'linux'
  return 'unknown'
}

/**
 * Form factor. 'Mobi' is the standard marker; tablets are the awkward case.
 *
 * The marker is matched as a PREFIX (`\bMobi`, no trailing boundary) because the
 * token appears as both "Mobi" and "Mobile" in the wild — Chrome on Android sends
 * "Mobile Safari". A trailing \b there matches only the bare form, which silently
 * files every Android phone as a tablet.
 */
export function detectDeviceType(ua: string, platform: DevicePlatform, touchPoints = 0): DeviceType {
  if (/\biPad\b/i.test(ua)) return 'tablet'
  if (/\b(iPhone|iPod)\b/i.test(ua)) return 'mobile'
  // An Android tablet is an Android UA WITHOUT the Mobi marker — that is the
  // documented difference and there is no better signal.
  if (platform === 'android') return /\bMobi/i.test(ua) ? 'mobile' : 'tablet'
  if (platform === 'ios') return touchPoints > 1 ? 'tablet' : 'mobile'
  if (/\bMobi/i.test(ua)) return 'mobile'
  if (/\bTablet\b/i.test(ua)) return 'tablet'
  if (platform === 'unknown') return 'unknown'
  return 'desktop'
}

/** Marketing OS version where one is knowable, else the raw kernel/build number. */
export function detectOsVersion(ua: string, platform: DevicePlatform): string | null {
  switch (platform) {
    case 'windows': {
      const nt = firstMatch(ua, [/Windows NT ([\d.]+)/])
      if (!nt) return null
      // Windows 11 is indistinguishable from 10 in the UA string (both report NT
      // 10.0) — reporting "10" for an 11 machine is wrong, so report neither.
      const names: Record<string, string> = { '6.1': '7', '6.2': '8', '6.3': '8.1' }
      return names[nt] ?? (nt === '10.0' ? null : nt)
    }
    case 'macos':
      return firstMatch(ua, [/Mac OS X ([\d_.]+)/])
    case 'ios':
      return firstMatch(ua, [/OS ([\d_]+) like Mac OS X/, /Version\/([\d.]+)/])
    case 'android':
      return firstMatch(ua, [/Android ([\d.]+)/])
    case 'chromeos':
      return firstMatch(ua, [/CrOS \S+ ([\d.]+)/])
    default:
      return null
  }
}

interface BrowserPattern {
  name: string
  /** Must NOT match — the "everything pretends to be Chrome" problem. */
  not?: RegExp
  version: RegExp
}

// Order matters throughout: every Chromium browser says "Chrome", and every one of
// them says "Safari" too, so the derivatives are tested before the browsers they
// impersonate and Safari is tested last.
const BROWSERS: BrowserPattern[] = [
  { name: 'Edge', version: /Edg(?:e|A|iOS)?\/([\d.]+)/ },
  { name: 'Opera', version: /(?:OPR|Opera)\/([\d.]+)/ },
  { name: 'Samsung Internet', version: /SamsungBrowser\/([\d.]+)/ },
  { name: 'Vivaldi', version: /Vivaldi\/([\d.]+)/ },
  { name: 'Brave', version: /Brave\/([\d.]+)/ },
  { name: 'Firefox', version: /(?:Firefox|FxiOS)\/([\d.]+)/ },
  { name: 'Chrome', version: /(?:Chrome|CriOS)\/([\d.]+)/ },
  { name: 'Safari', not: /Chrom(?:e|ium)|Android/, version: /Version\/([\d.]+)/ }
]

/** Browser family and its major version. */
export function detectBrowser(ua: string): { browser: string | null; browserVersion: string | null } {
  for (const candidate of BROWSERS) {
    if (candidate.not?.test(ua)) continue
    const m = candidate.version.exec(ua)
    if (m?.[1]) return { browser: candidate.name, browserVersion: m[1] }
  }
  // Safari on iOS inside a webview / home-screen PWA has no Version/ token at all.
  if (/\bSafari\//.test(ua) && !/Chrom(?:e|ium)/.test(ua)) return { browser: 'Safari', browserVersion: null }
  return { browser: null, browserVersion: null }
}

/** Everything derivable from one UA string (+ the touch-points hint for iPadOS). */
export function parseUserAgent(ua: string, touchPoints = 0): ParsedUserAgent {
  const platform = detectPlatform(ua, touchPoints)
  const { browser, browserVersion } = detectBrowser(ua)
  return {
    platform,
    deviceType: detectDeviceType(ua, platform, touchPoints),
    osVersion: detectOsVersion(ua, platform),
    browser,
    browserVersion
  }
}

/** The icon a platform gets in the Devices list. */
export function platformIcon(platform: DevicePlatform, deviceType: DeviceType): string {
  switch (platform) {
    case 'ios':
    case 'android':
      return deviceType === 'tablet' ? 'i-lucide-tablet' : 'i-lucide-smartphone'
    case 'macos':
      return 'i-lucide-laptop'
    case 'windows':
      return 'i-lucide-monitor'
    case 'linux':
      return 'i-lucide-terminal'
    case 'chromeos':
      return 'i-lucide-laptop'
    default:
      return deviceType === 'mobile' ? 'i-lucide-smartphone' : 'i-lucide-monitor'
  }
}

/** Display name for a platform ("macOS", "Windows"). Localized labels live in i18n;
 *  these are product names, which don't translate. */
export function platformLabel(platform: DevicePlatform): string {
  switch (platform) {
    case 'macos':
      return 'macOS'
    case 'ios':
      return 'iOS / iPadOS'
    case 'windows':
      return 'Windows'
    case 'android':
      return 'Android'
    case 'linux':
      return 'Linux'
    case 'chromeos':
      return 'ChromeOS'
    default:
      return 'Unknown'
  }
}

/** Major version only — "Chrome 141", not "Chrome 141.0.7390.54". */
export function majorVersion(version: string | null): string | null {
  if (!version) return null
  const major = version.split('.')[0]
  return major || null
}
