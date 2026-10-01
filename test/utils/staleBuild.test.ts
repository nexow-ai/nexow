// @vitest-environment node
// A tab on an older build than the deployed one meets a route it has never
// heard of and shows "Page not found". It reloads into the new build — but only
// for a 404, only when the deployed build really is different, and only once
// per path and build, so a page that is genuinely missing never loops.

import { describe, it, expect, vi } from 'vitest'
import {
  activateNewestServiceWorker,
  fetchLatestBuildId,
  isNotFoundError,
  shouldReloadForStaleBuild,
  staleBuildMarker
} from '~/utils/staleBuild'

describe('isNotFoundError', () => {
  it('recognises the router 404 by either status field', () => {
    expect(isNotFoundError({ statusCode: 404 })).toBe(true)
    expect(isNotFoundError({ status: 404 })).toBe(true)
    expect(isNotFoundError({ statusCode: 500 })).toBe(false)
    expect(isNotFoundError(null)).toBe(false)
    expect(isNotFoundError('404')).toBe(false)
  })
})

describe('shouldReloadForStaleBuild', () => {
  const base = { current: 'build-a', latest: 'build-b', path: '/ws/x', previous: null }

  it('reloads a 404 when a newer build is deployed', () => {
    expect(shouldReloadForStaleBuild(base)).toBe(true)
  })

  it('leaves a 404 on the current build alone — that page really is missing', () => {
    expect(shouldReloadForStaleBuild({ ...base, latest: 'build-a' })).toBe(false)
  })

  it('tries only once per path and deployed build', () => {
    const previous = staleBuildMarker('/ws/x', 'build-b')
    expect(shouldReloadForStaleBuild({ ...base, previous })).toBe(false)
    // Another path, or a later deploy, is a fresh attempt.
    expect(shouldReloadForStaleBuild({ ...base, previous, path: '/ws/y' })).toBe(true)
    expect(shouldReloadForStaleBuild({ ...base, previous, latest: 'build-c' })).toBe(true)
  })

  it('never reloads without a memory to stop a loop, or without both ids', () => {
    expect(shouldReloadForStaleBuild({ ...base, previous: undefined })).toBe(false)
    expect(shouldReloadForStaleBuild({ ...base, latest: null })).toBe(false)
    expect(shouldReloadForStaleBuild({ ...base, current: '' })).toBe(false)
    expect(shouldReloadForStaleBuild({ ...base, current: 'dev' })).toBe(false)
  })
})

describe('fetchLatestBuildId', () => {
  it('reads the id from the app manifest, bypassing caches', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'build-b', timestamp: 1 })))
    expect(await fetchLatestBuildId('/_nuxt/builds/latest.json', fetcher as unknown as typeof fetch)).toBe('build-b')
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/^\/_nuxt\/builds\/latest\.json\?\d+$/)
    expect(init.cache).toBe('no-store')
  })

  it('is null when the manifest is missing, malformed or unreachable', async () => {
    const missing = vi.fn(async () => new Response('nope', { status: 404 }))
    const html = vi.fn(async () => new Response('<!doctype html>'))
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    expect(await fetchLatestBuildId('/m', missing as unknown as typeof fetch)).toBeNull()
    expect(await fetchLatestBuildId('/m', html as unknown as typeof fetch)).toBeNull()
    expect(await fetchLatestBuildId('/m', offline as unknown as typeof fetch)).toBeNull()
  })
})

describe('activateNewestServiceWorker', () => {
  function container(reg: Partial<ServiceWorkerRegistration> | undefined, controlled = true) {
    const listeners: Array<() => void> = []
    return {
      controller: controlled ? {} : null,
      getRegistration: vi.fn(async () => reg),
      addEventListener: vi.fn((_: string, fn: () => void) => { listeners.push(fn) }),
      fire: () => listeners.forEach((fn) => fn())
    }
  }

  it('does nothing on a page no worker controls', async () => {
    const c = container(undefined, false)
    await activateNewestServiceWorker(c as unknown as ServiceWorkerContainer)
    expect(c.getRegistration).not.toHaveBeenCalled()
  })

  it('tells a waiting worker to take over, and waits for it', async () => {
    const waiting = { postMessage: vi.fn() }
    const reg = { waiting, update: vi.fn() } as unknown as ServiceWorkerRegistration
    const c = container(reg)
    const done = activateNewestServiceWorker(c as unknown as ServiceWorkerContainer)
    await vi.waitFor(() => expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }))
    c.fire()
    await done
    expect(reg.update).not.toHaveBeenCalled()
  })

  it('asks for an update first when nothing is waiting, and gives up quietly', async () => {
    const reg = { waiting: null, installing: null, update: vi.fn(async () => undefined) }
    const c = container(reg as unknown as ServiceWorkerRegistration)
    await activateNewestServiceWorker(c as unknown as ServiceWorkerContainer, 10)
    expect(reg.update).toHaveBeenCalled()
  })
})
