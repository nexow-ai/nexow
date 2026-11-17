// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadNuxtConfig } from '@nuxt/kit'
import { isSamePath, withoutBase } from 'ufo'
import { guardedMobileShellHealthPrelude, mobileShellHealthPrelude } from '~/widgets/mobileShellHealth'

let rules: Record<string, { ssr?: boolean, headers?: Record<string, string> }>
let scripts: Array<{ key?: string, innerHTML?: string }>
beforeAll(async () => {
  // Runtime loading keeps nuxt.config in its generated node TypeScript project;
  // a static import incorrectly checks module options in the app/test project.
  const config = await loadNuxtConfig({ cwd: process.cwd(), dotenv: false })
  rules = config.routeRules as typeof rules
  scripts = config.app?.head?.script as typeof scripts
})

describe('generic offline mobile shell route', () => {
  it('uses a path-free CSR shell only for the public placeholder, retaining private page rules', () => {
    expect(rules['/embed/mobile/__shell']?.ssr).toBe(false)
    expect(rules['/embed/mobile/**']?.ssr).not.toBe(false)
    expect(rules['/embed/w/**']?.ssr).not.toBe(false)
    expect(rules['/embed/**']?.headers?.['cache-control']).toBe('private, no-store')
    expect(rules['/api/mobile/**']?.headers?.['cache-control']).toBe('private, no-store')
  })

  it('marks the public mobile CSR shell as preparing before the page or iframe exists', () => {
    const script = scripts.find(value => value.key === 'native-shell-health')?.innerHTML
    expect(script).toBe(guardedMobileShellHealthPrelude)
    expect(script).toContain(mobileShellHealthPrelude)
    for (const pathname of ['/embed/mobile/__shell', '/embed/mobile/widget-123']) {
      const host = { location: { pathname }, window: {}, Date: { now: () => 123 } }
      runInNewContext(script!, host)
      expect(host.window).toEqual({ __nexowMobileShellStatus: { version: 1, state: 'preparing', startedAt: 123 } })
    }
  })

  it('does not mark unrelated pages or reset an existing mobile lifecycle state', () => {
    for (const pathname of ['/', '/embed/w/widget-123', '/embed/mobile-other/widget-123']) {
      const host = { location: { pathname }, window: {} }
      runInNewContext(guardedMobileShellHealthPrelude, host)
      expect(host.window).toEqual({})
    }
    for (const state of ['ready', 'error']) {
      const status = { version: 1, state, startedAt: 123 }
      const host = { location: { pathname: '/embed/mobile/widget-123' }, window: { __nexowMobileShellStatus: status } }
      runInNewContext(guardedMobileShellHealthPrelude, host)
      expect(host.window.__nexowMobileShellStatus).toBe(status)
    }
  })

  it('keeps widget identity in the installed Nuxt router when the generic CSR payload omits its path', () => {
    // Exercise Nuxt's actual hydration path selection: an SSR generic shell
    // reproduced the native rejection by forcing router.replace(__shell).
    const source = readFileSync(new URL('../../node_modules/nuxt/dist/pages/runtime/plugins/router.js', import.meta.url), 'utf8')
    const declaration = source.match(/function createCurrentLocation\([^]*?\n\}/)?.[0]
    expect(declaration).toBeTruthy()
    const locationFor = runInNewContext(`(${declaration})`, { isSamePath, withoutBase }) as (base: string, location: { pathname: string, search: string, hash: string }, path?: string) => string
    for (const pathname of ['/embed/mobile/widget-123', '/embed/mobile/session-123']) {
      const location = { pathname, search: '?shared=1', hash: '' }
      expect(locationFor('/', location, undefined)).toBe(pathname + '?shared=1')
      expect(locationFor('/', location, '/embed/mobile/__shell')).toBe('/embed/mobile/__shell?shared=1')
    }
  })
})
