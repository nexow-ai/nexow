// @vitest-environment node
//
// The user-agent table behind the Devices list. Every case here is a real UA
// string, because the whole point of hand-rolling this (instead of shipping a
// megabyte of crawler regexes to every client) is that the six families we care
// about are pinned by tests rather than by hope.
//
// The traps this locks down are the ones that make device lists wrong everywhere:
// every Chromium browser says "Chrome", every one of them says "Safari" too, an
// Android tablet is an Android phone minus one token, and an iPad has reported
// itself as a Mac since iPadOS 13.

import { describe, it, expect } from 'vitest'
import {
  detectBrowser,
  detectDeviceType,
  detectOsVersion,
  detectPlatform,
  majorVersion,
  parseUserAgent,
  platformIcon,
  platformLabel
} from '~/devices/userAgent'

const UA = {
  win11Chrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  win7Firefox: 'Mozilla/5.0 (Windows NT 6.1; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  macEdge:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipadLegacy:
    'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  androidPhone:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/136.0.0.0 Mobile Safari/537.36',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  chromeOs:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  opera:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 OPR/123.0.0.0',
  crios:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1'
}

describe('detectPlatform', () => {
  it('reads the OS family off the standard desktop strings', () => {
    expect(detectPlatform(UA.win11Chrome)).toBe('windows')
    expect(detectPlatform(UA.macSafari)).toBe('macos')
    expect(detectPlatform(UA.linuxFirefox)).toBe('linux')
  })

  it('prefers Android and ChromeOS over the "Linux" they both contain', () => {
    expect(detectPlatform(UA.androidPhone)).toBe('android')
    expect(detectPlatform(UA.chromeOs)).toBe('chromeos')
  })

  it('reads iOS off the device tokens', () => {
    expect(detectPlatform(UA.iphone)).toBe('ios')
    expect(detectPlatform(UA.ipadLegacy)).toBe('ios')
  })

  it('calls a touch-capable "Mac" an iPad — iPadOS 13+ sends the desktop UA', () => {
    // Identical string, different answer: the only signal is maxTouchPoints.
    expect(detectPlatform(UA.macSafari, 0)).toBe('macos')
    expect(detectPlatform(UA.macSafari, 5)).toBe('ios')
  })

  it('falls back to unknown rather than guessing', () => {
    expect(detectPlatform('curl/8.7.1')).toBe('unknown')
    expect(detectPlatform('')).toBe('unknown')
  })
})

describe('detectDeviceType', () => {
  it('separates Android phones from Android tablets by the Mobi token', () => {
    expect(detectDeviceType(UA.androidPhone, 'android')).toBe('mobile')
    expect(detectDeviceType(UA.androidTablet, 'android')).toBe('tablet')
  })

  it('classifies Apple hardware', () => {
    expect(detectDeviceType(UA.iphone, 'ios')).toBe('mobile')
    expect(detectDeviceType(UA.ipadLegacy, 'ios')).toBe('tablet')
    // A desktop-UA iPad: platform already resolved to ios, touch points say tablet.
    expect(detectDeviceType(UA.macSafari, 'ios', 5)).toBe('tablet')
  })

  it('treats a placed desktop OS as a desktop', () => {
    expect(detectDeviceType(UA.win11Chrome, 'windows')).toBe('desktop')
    expect(detectDeviceType(UA.linuxFirefox, 'linux')).toBe('desktop')
  })

  it('stays unknown when the platform is unknown', () => {
    expect(detectDeviceType('curl/8.7.1', 'unknown')).toBe('unknown')
  })
})

describe('detectOsVersion', () => {
  it('maps the NT numbers people recognise', () => {
    expect(detectOsVersion(UA.win7Firefox, 'windows')).toBe('7')
  })

  it('reports nothing for NT 10.0 — Windows 10 and 11 are indistinguishable there', () => {
    // Reporting "10" for an 11 machine would be a confident wrong answer; the
    // client hint (platformVersion) is the only thing that can tell them apart.
    expect(detectOsVersion(UA.win11Chrome, 'windows')).toBeNull()
  })

  it('normalises the underscore-separated Apple versions', () => {
    expect(detectOsVersion(UA.macSafari, 'macos')).toBe('10.15.7')
    expect(detectOsVersion(UA.iphone, 'ios')).toBe('18.1')
  })

  it('reads Android and ChromeOS versions', () => {
    expect(detectOsVersion(UA.androidPhone, 'android')).toBe('14')
    expect(detectOsVersion(UA.chromeOs, 'chromeos')).toBe('14541.0.0')
  })
})

describe('detectBrowser', () => {
  it('picks the derivative over the Chrome it impersonates', () => {
    expect(detectBrowser(UA.macEdge)).toEqual({ browser: 'Edge', browserVersion: '140.0.0.0' })
    expect(detectBrowser(UA.opera)).toEqual({ browser: 'Opera', browserVersion: '123.0.0.0' })
    expect(detectBrowser(UA.samsung)).toEqual({ browser: 'Samsung Internet', browserVersion: '26.0' })
  })

  it('only calls it Safari when no Chromium token is present', () => {
    expect(detectBrowser(UA.macSafari).browser).toBe('Safari')
    // Chrome on iOS is WebKit and carries Safari tokens — it is still Chrome.
    expect(detectBrowser(UA.crios)).toEqual({ browser: 'Chrome', browserVersion: '126.0.0.0' })
    // Android Chrome carries Safari too.
    expect(detectBrowser(UA.androidPhone).browser).toBe('Chrome')
  })

  it('recognises Firefox on both desktop and iOS', () => {
    expect(detectBrowser(UA.win7Firefox)).toEqual({ browser: 'Firefox', browserVersion: '128.0' })
    expect(detectBrowser('Mozilla/5.0 (iPhone) FxiOS/133.0 Mobile/15E148 Safari/605.1.15').browser).toBe('Firefox')
  })

  it('returns nulls for something that is not a browser', () => {
    expect(detectBrowser('curl/8.7.1')).toEqual({ browser: null, browserVersion: null })
  })
})

describe('parseUserAgent', () => {
  it('produces the whole record for a typical desktop', () => {
    expect(parseUserAgent(UA.win11Chrome)).toEqual({
      platform: 'windows',
      deviceType: 'desktop',
      osVersion: null,
      browser: 'Chrome',
      browserVersion: '141.0.0.0'
    })
  })

  it('produces the whole record for a phone', () => {
    expect(parseUserAgent(UA.iphone)).toEqual({
      platform: 'ios',
      deviceType: 'mobile',
      osVersion: '18.1',
      browser: 'Safari',
      browserVersion: '18.1'
    })
  })

  it('never throws on junk input', () => {
    expect(() => parseUserAgent('')).not.toThrow()
    expect(parseUserAgent('').platform).toBe('unknown')
  })
})

describe('display helpers', () => {
  it('gives phones and tablets their own icons', () => {
    expect(platformIcon('ios', 'mobile')).toBe('i-lucide-smartphone')
    expect(platformIcon('ios', 'tablet')).toBe('i-lucide-tablet')
    expect(platformIcon('android', 'tablet')).toBe('i-lucide-tablet')
    expect(platformIcon('windows', 'desktop')).toBe('i-lucide-monitor')
  })

  it('uses the product spellings people expect', () => {
    expect(platformLabel('macos')).toBe('macOS')
    expect(platformLabel('chromeos')).toBe('ChromeOS')
  })

  it('shortens a version to its major', () => {
    expect(majorVersion('141.0.7390.54')).toBe('141')
    expect(majorVersion('18.1')).toBe('18')
    expect(majorVersion(null)).toBeNull()
  })
})
