// app/plugins/pwa-update.client.ts — the only thing that ever activates a downloaded
// build in an installed PWA. Pinned here:
//
//   1. $pwa is provided AFTER this plugin's setup (@vite-pwa/nuxt is enforce 'post'). The
//      old version read it at setup, found nothing, and never offered an update — installs
//      stayed on their first build until reinstalled.
//   2. A waiting build is applied when the app is hidden (or offered while visible), but
//      never while a screen recording would be lost to the reload.
//   3. Coming back to the foreground checks for a new build, at most every 5 minutes.
//   4. On the sign-in wall the waiting build is applied immediately — no Copilot turn to
//      protect, and the AuthModal covers the toaster (#200).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import { __resetAppBoot, setBootState } from '~/composables/account/useAppBoot'

const notifyMock = vi.fn()
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

let recorderIdle = true
vi.mock('~/composables/ui-chrome/useScreenRecorder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/ui-chrome/useScreenRecorder')>()),
  isScreenRecorderIdle: () => recorderIdle
}))

const { default: plugin } = await import('~/plugins/pwa-update.client')

let visibility: DocumentVisibilityState = 'visible'
function setVisibility(next: DocumentVisibilityState) {
  visibility = next
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Boots the plugin the way Nuxt does: setup first, $pwa provided later, then mount. */
function boot() {
  const hooks: Record<string, () => void> = {}
  const nuxtApp: Record<string, unknown> = { hook: (name: string, fn: () => void) => { hooks[name] = fn } }
  ;(plugin as unknown as (app: unknown) => void)(nuxtApp)
  const update = vi.fn(async () => {})
  const pwa = reactive({
    needRefresh: false,
    updateServiceWorker: vi.fn(async () => {}),
    getSWRegistration: () => ({ update })
  })
  nuxtApp.$pwa = pwa
  hooks['app:mounted']!()
  return { pwa, update }
}

describe('pwa-update plugin', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    visibility = 'visible'
    recorderIdle = true
    notifyMock.mockClear()
    __resetAppBoot()
    setBootState('ready')
  })
  afterEach(() => vi.useRealTimers())

  it('offers a downloaded build, then applies it when the app is hidden', async () => {
    const { pwa } = boot()
    pwa.needRefresh = true
    await nextTick()
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Update ready' }))
    expect(pwa.updateServiceWorker).not.toHaveBeenCalled()

    setVisibility('hidden')
    expect(pwa.updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('applies a build that finished downloading while already hidden', async () => {
    const { pwa } = boot()
    setVisibility('hidden')
    pwa.needRefresh = true
    await nextTick()
    expect(pwa.updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('applies a waiting build immediately on the sign-in wall', async () => {
    setBootState('wall')
    const { pwa } = boot()
    pwa.needRefresh = true
    await nextTick()
    expect(pwa.updateServiceWorker).toHaveBeenCalledWith(true)
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('applies a waiting build when boot settles on the wall', async () => {
    const { pwa } = boot()
    pwa.needRefresh = true
    await nextTick()
    expect(notifyMock).toHaveBeenCalled()
    expect(pwa.updateServiceWorker).not.toHaveBeenCalled()

    setBootState('wall')
    await nextTick()
    expect(pwa.updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('holds the update while a screen recording would be lost', async () => {
    const { pwa } = boot()
    recorderIdle = false
    pwa.needRefresh = true
    await nextTick()
    setVisibility('hidden')
    expect(pwa.updateServiceWorker).not.toHaveBeenCalled()
  })

  it('holds the update while a widget build streams, and applies it once the build settles', async () => {
    vi.useFakeTimers()
    const { beginWidgetAbort, endWidgetAbort } = await import('~/composables/codegen/useWidgetGeneration')
    const { pwa } = boot()
    const run = beginWidgetAbort('w1')
    pwa.needRefresh = true
    await nextTick()
    setVisibility('hidden')
    expect(pwa.updateServiceWorker).not.toHaveBeenCalled()

    endWidgetAbort('w1', run)
    expect(pwa.updateServiceWorker).not.toHaveBeenCalled() // the ack lands first
    vi.advanceTimersByTime(10_000)
    expect(pwa.updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('checks for a new build on resume, at most every 5 minutes', () => {
    vi.useFakeTimers()
    const { update } = boot()
    setVisibility('hidden')
    setVisibility('visible')
    expect(update).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5 * 60 * 1000)
    setVisibility('hidden')
    setVisibility('visible')
    expect(update).toHaveBeenCalledTimes(1)
  })
})
