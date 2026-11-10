// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  WIDGET_APP_HOST_RE,
  appsHostRedirectsPath,
  firstPartyHostnames,
  isWidgetAppHost,
  mainAppOrigin,
  mainHostRedirectsPath,
  widgetAppOrigin
} from '~/widgets/pwa/origin'

describe('widget app host mapping', () => {
  it.each([
    ['https://x.nexow.ai', 'https://apps.nexow.ai'],
    ['https://x-dev.nexow.ai', 'https://apps-dev.nexow.ai'],
    ['https://x-stg.nexow.ai', 'https://apps-stg.nexow.ai'],
    ['http://x.localhost:3100', 'http://apps.localhost:3100']
  ])('maps %s to %s and back', (main, apps) => {
    expect(widgetAppOrigin(main)).toBe(apps)
    expect(mainAppOrigin(apps)).toBe(main)
    expect(widgetAppOrigin(apps)).toBe(apps)
    expect(mainAppOrigin(main)).toBe(main)
  })

  it.each([
    'https://nexow.abc.workers.dev',
    'http://localhost:3000',
    'https://nexow.ai',
    'https://x.evil.example'
  ])('leaves %s on its one origin', (origin) => {
    expect(widgetAppOrigin(origin)).toBe(origin)
    expect(mainAppOrigin(origin)).toBe(origin)
  })

  it('recognises only the apps host as the apps host', () => {
    expect(isWidgetAppHost('apps.nexow.ai')).toBe(true)
    expect(isWidgetAppHost('apps-stg.nexow.ai')).toBe(true)
    expect(isWidgetAppHost('x.nexow.ai')).toBe(false)
    expect(isWidgetAppHost('apps.evil.example')).toBe(false)
  })

  it('counts both names of a deployment as first-party, and nothing else', () => {
    expect(firstPartyHostnames('apps.nexow.ai').sort()).toEqual(['apps.nexow.ai', 'x.nexow.ai'])
    expect(firstPartyHostnames('x-dev.nexow.ai').sort()).toEqual(['apps-dev.nexow.ai', 'x-dev.nexow.ai'])
    expect(firstPartyHostnames('localhost')).toEqual(['localhost'])
  })

  it('keeps the inline shell script in step, because it runs before any bundle', () => {
    const template = readFileSync(join(process.cwd(), 'app', 'spa-loading-template.html'), 'utf8')
    expect(template).toContain(`/${WIDGET_APP_HOST_RE.source}/`)
  })
})

describe('which host serves what', () => {
  it.each(['/', '/share', '/p/abc', '/@someone', '/docs/privacy', '/ws/abc'])('the apps host hands page %s back', (path) => {
    expect(appsHostRedirectsPath(path)).toBe(true)
  })

  it.each([
    '/widget-app/abcdef/',
    '/widget-app/abcdef/sw.js',
    '/widget-install',
    '/api/widget-app/abcdef',
    '/api/mobile/widgets/abcdef/state',
    '/_nuxt/entry.js',
    '/_i18n/en.json',
    '/.well-known/apple-app-site-association',
    '/someone/apps/slug/route',
    '/someone/api/route',
    '/pwa-192x192.png'
  ])('the apps host serves %s itself', (path) => {
    expect(appsHostRedirectsPath(path)).toBe(false)
  })

  it('the main host hands over only the widget app routes', () => {
    expect(mainHostRedirectsPath('/widget-app/abcdef/')).toBe(true)
    // Its page hands this host's session over first, then moves on (installEntry.ts).
    expect(mainHostRedirectsPath('/widget-install')).toBe(false)
    expect(mainHostRedirectsPath('/')).toBe(false)
    expect(mainHostRedirectsPath('/api/widget-app/abcdef')).toBe(false)
  })
})
