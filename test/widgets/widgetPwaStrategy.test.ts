// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { androidChromeIntent, installStrategy, readInstallContext } from '~/widgets/pwa/strategy'

const UA = {
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  samsungAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  safariIphone18: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  safariIphone26: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1',
  chromeIphone163: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/110.0.0.0 Mobile/15E148 Safari/604.1',
  firefoxIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15',
  edgeIphone26: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 EdgiOS/140.0.0.0 Mobile/15E148 Safari/605.1.15',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  tiktokIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_40.0.0 BytedanceWebview/d8a21c6',
  instagramAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 Instagram 350.0.0'
}

const strategyFor = (ua: string, device: { maxTouchPoints?: number; standalone?: boolean } = {}) =>
  installStrategy(readInstallContext(ua, device))

describe('install strategy', () => {
  it.each([
    ['Chrome on Windows', UA.chromeWindows],
    ['Edge on Windows', UA.edgeWindows],
    ['Chrome on a Mac', UA.chromeMac]
  ])('%s gets the native prompt in a popup', (_name, ua) => {
    expect(strategyFor(ua)).toEqual({ kind: 'prompt', surface: 'popup' })
  })

  it.each([
    ['Chrome on Android', UA.chromeAndroid],
    ['Samsung Internet', UA.samsungAndroid]
  ])('%s gets the native prompt in a tab', (_name, ua) => {
    expect(strategyFor(ua)).toEqual({ kind: 'prompt', surface: 'tab' })
  })

  it('walks iPhone Safari through Add to Home Screen', () => {
    expect(strategyFor(UA.safariIphone18)).toEqual({ kind: 'ios-steps', shareInMenu: false, browser: 'safari' })
  })

  it('knows Safari 26 moved Share behind the menu, though its OS version is frozen at 18', () => {
    expect(strategyFor(UA.safariIphone26)).toEqual({ kind: 'ios-steps', shareInMenu: true, browser: 'safari' })
  })

  it('walks Chrome on iPhone through it too, which can add since iOS 16.4', () => {
    expect(strategyFor(UA.chromeIphone)).toEqual({ kind: 'ios-steps', shareInMenu: false, browser: 'chrome' })
  })

  it('walks the other iOS browsers through their own Share menu, never Safari 26 menu steps', () => {
    expect(strategyFor(UA.firefoxIphone)).toEqual({ kind: 'ios-steps', shareInMenu: false, browser: 'other' })
    expect(strategyFor(UA.edgeIphone26)).toEqual({ kind: 'ios-steps', shareInMenu: false, browser: 'other' })
  })

  it('sends a browser other than Safari on iOS before 16.4 to Safari, the only one that could add', () => {
    expect(strategyFor(UA.chromeIphone163)).toEqual({ kind: 'open-in-browser', browser: 'safari' })
  })

  it('recognises an iPad, which reports itself as a Mac', () => {
    expect(strategyFor(UA.ipad, { maxTouchPoints: 5 }).kind).toBe('ios-steps')
    expect(strategyFor(UA.ipad, { maxTouchPoints: 0 }).kind).toBe('mac-safari-steps')
  })

  it('walks Mac Safari through Add to Dock', () => {
    expect(strategyFor(UA.safariMac)).toEqual({ kind: 'mac-safari-steps' })
  })

  it('walks Firefox on Android through its menu', () => {
    expect(strategyFor(UA.firefoxAndroid)).toEqual({ kind: 'firefox-android-steps' })
  })

  it('tells Firefox desktop plainly, because it has no way to install', () => {
    expect(strategyFor(UA.firefoxLinux)).toEqual({ kind: 'use-another-browser' })
  })

  it('sends an in-app browser out, to Safari on iOS', () => {
    expect(strategyFor(UA.tiktokIphone)).toEqual({ kind: 'open-in-browser', browser: 'safari' })
    expect(strategyFor(UA.instagramAndroid)).toEqual({ kind: 'open-in-browser', browser: 'default' })
  })

  describe('from inside installed Nexow', () => {
    it('leaves for Chrome on Android, because nothing can install from in there', () => {
      expect(strategyFor(UA.chromeAndroid, { standalone: true })).toEqual({ kind: 'android-intent' })
    })

    it('sends iOS to Safari', () => {
      expect(strategyFor(UA.safariIphone18, { standalone: true })).toEqual({ kind: 'open-in-browser', browser: 'safari' })
    })

    it('uses a plain tab on desktop, because a popup could stay inside the app', () => {
      expect(strategyFor(UA.chromeWindows, { standalone: true })).toEqual({ kind: 'prompt', surface: 'tab' })
    })
  })
})

describe('androidChromeIntent', () => {
  const ticket = 'a'.repeat(43)
  const device = 'device-key-1234'
  const url = `https://apps.nexow.ai/widget-app/widget-123/?install=1#t=${ticket}&c=1&d=${device}`

  it('targets Chrome explicitly, so installed Nexow cannot catch the link', () => {
    const intent = androidChromeIntent(url)
    expect(intent.startsWith('intent://apps.nexow.ai/widget-app/widget-123/')).toBe(true)
    expect(intent).toContain('#Intent;scheme=https;package=com.android.chrome;')
    expect(intent.endsWith(';end')).toBe(true)
  })

  it('moves everything to the query, because an intent URL has no fragment to spare', () => {
    expect(androidChromeIntent(url)).toContain(`?install=1&t=${ticket}&c=1&d=${device}#Intent`)
  })

  it('falls back to the plain page if Chrome is not there', () => {
    const fallback = /S\.browser_fallback_url=([^;]+);/.exec(androidChromeIntent(url))![1]!
    expect(decodeURIComponent(fallback)).toBe(`https://apps.nexow.ai/widget-app/widget-123/?install=1&t=${ticket}&c=1&d=${device}`)
  })
})

describe('offline launch plumbing', () => {
  it('seeds the state key the supabase module actually waits on', () => {
    // If a module upgrade renames this, launches quietly go back to waiting on the network.
    const module = readFileSync(join(process.cwd(), 'node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseSession.js'), 'utf8')
    const plugin = readFileSync(join(process.cwd(), 'app/plugins/00.widget-app-session.client.ts'), 'utf8')
    const key = /useState\("([^"]+)"/.exec(module)?.[1]
    expect(key).toBeTruthy()
    expect(plugin).toContain(`useState<unknown>('${key}'`)
  })

  it('runs ahead of the module plugin that would wait', () => {
    const plugin = readFileSync(join(process.cwd(), 'app/plugins/00.widget-app-session.client.ts'), 'utf8')
    expect(Number(/order:\s*(-\d+)/.exec(plugin)?.[1])).toBeLessThan(-20)
  })
})
