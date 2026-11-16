// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const template = readFileSync(new URL('../../app/spa-loading-template.html', import.meta.url), 'utf8')
const scripts = [...template.matchAll(/<script>([^]*?)<\/script>/g)].map(match => match[1]!)
function boot(url: string, consent: string | null = null) {
  const removed = new Set<string>()
  const splash = { remove: () => removed.add('nexow-splash'), querySelector: vi.fn(() => null) }
  const styles = { remove: () => removed.add('nexow-splash-styles') }
  const createElement = vi.fn(() => ({ id: '', style: { cssText: '' }, setAttribute: vi.fn(), appendChild: vi.fn() }))
  const appendChild = vi.fn()
  const stored = new Map(consent === null ? [] : [['nexow-cookie-consent', consent]])
  const storage = { getItem: vi.fn((key: string) => stored.get(key) ?? null), setItem: vi.fn((key: string, value: string) => stored.set(key, value)), removeItem: vi.fn((key: string) => stored.delete(key)) }
  const register = vi.fn(async (_url: string | URL, _options?: unknown) => ({}))
  const navigator = { serviceWorker: { register } }
  const location = Object.assign(new URL(url), { replace: vi.fn() })
  const timers = { setTimeout: vi.fn(), setInterval: vi.fn(), requestAnimationFrame: vi.fn() }
  const host = {
    window: {} as Record<string, unknown>, location, navigator, URL, localStorage: storage, sessionStorage: { getItem: vi.fn(() => null) }, ...timers,
    document: {
      getElementById: (id: string) => removed.has(id) ? null : id === 'nexow-splash' ? splash : id === 'nexow-splash-styles' ? styles : null,
      createElement, body: { appendChild }, documentElement: { style: {} }, querySelector: vi.fn(() => null)
    }
  }
  for (const script of scripts) runInNewContext(script, host)
  return { ...host, removed, splash, createElement, appendChild, stored, storage, register, timers }
}

describe('native mobile CSR loading template', () => {
  it.each([
    ['https://x.nexow.ai/embed/mobile/widget-123', null],
    ['https://x.nexow.ai/embed/mobile/__shell', '1'],
    ['http://127.0.0.1:3210/embed/mobile/session-123?shared=1', '0']
  ])('removes desktop overlays before any progress or consent setup at %s', (url, consent) => {
    const target = boot(url!, consent)
    expect(target.removed).toEqual(new Set(['nexow-splash', 'nexow-splash-styles']))
    expect(target.splash.querySelector).not.toHaveBeenCalled()
    expect(target.createElement).not.toHaveBeenCalled()
    expect(target.appendChild).not.toHaveBeenCalled()
    expect(target.storage.getItem).not.toHaveBeenCalled()
    expect(target.storage.setItem).not.toHaveBeenCalled()
    expect(target.storage.removeItem).not.toHaveBeenCalled()
    expect(target.stored.get('nexow-cookie-consent') ?? null).toBe(consent)
    expect(target.window.nexowSplashFinish).toBeUndefined()
    expect(target.window.__nexowWidgetApp).toBe(false)
    expect(target.navigator.serviceWorker.register).toBe(target.register)
    for (const timer of Object.values(target.timers)) expect(timer).not.toHaveBeenCalled()
  })

  it.each(['/', '/embed/w/widget-123', '/embed/mobile-other/widget-123'])('keeps desktop template handling outside the native prefix: %s', path => {
    const target = boot('https://x.nexow.ai' + path)
    expect(target.removed.size).toBe(0)
    expect(target.splash.querySelector).toHaveBeenCalled()
  })

  it('retains the installed-widget splash and its root-worker registration guard', async () => {
    const target = boot('https://apps.nexow.ai/widget-app/widget-123/')
    expect(target.removed).toEqual(new Set(['nexow-splash', 'nexow-splash-styles']))
    expect(target.appendChild).toHaveBeenCalledWith(expect.objectContaining({ id: 'nexow-widget-splash' }))
    expect(target.window.__nexowWidgetApp).toBe(true)
    await expect(target.navigator.serviceWorker.register('/sw.js')).rejects.toThrow('root service worker')
    await target.navigator.serviceWorker.register('/widget-app/widget-123/sw.js')
    expect(target.register).toHaveBeenCalledOnce()
  })

  it('retains apps-host redirects before selecting the native template bypass', () => {
    const target = boot('https://apps-stg.nexow.ai/embed/mobile/widget-123?shared=1#section')
    expect(target.location.replace).toHaveBeenCalledWith('https://x-stg.nexow.ai/embed/mobile/widget-123?shared=1#section')
  })
})
