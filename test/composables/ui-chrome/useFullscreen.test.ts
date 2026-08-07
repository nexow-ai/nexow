// useFullscreen — the shared browser-fullscreen state behind the header button,
// the canvas context menu and the workspace rail.
//
// What this protects:
//  - the state is ADOPTED from the browser on first use, so a tab that reloads
//    while already fullscreen doesn't render "enter fullscreen";
//  - exactly one `fullscreenchange` listener is wired however many components call
//    the composable (the module-level `_initialized` guard) — and that listener is
//    what keeps the button honest when the user leaves fullscreen with Esc, which
//    the app never hears about otherwise;
//  - every caller reads one shared flag, not its own copy;
//  - toggle() picks the right direction, and a REJECTED request (no user gesture,
//    an iframe without allow="fullscreen", a browser that refuses) is swallowed
//    rather than escaping as an unhandled rejection from a menu click.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import { useFullscreen } from '~/composables/ui-chrome/useFullscreen'

const requestFullscreen = vi.fn(async () => {})
const exitFullscreen = vi.fn(async () => {})

/** happy-dom implements no fullscreen API, so define the three members the
 *  composable reads. `configurable` so each case can move the document in and out. */
function define(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
}

const fullscreenEl = { tagName: 'HTML' } as unknown as Element

function setFullscreenElement(el: Element | null) {
  define(document, 'fullscreenElement', el)
}

// MODULE SCOPE, not a hook: the one-time init runs on the FIRST useFullscreen() of
// the process, and the deep-link engine (a boot plugin) is already a caller. Hooks
// run after Nuxt boots, so a spy installed there would miss the registration and a
// document put into fullscreen there would miss the initial sync.
define(document, 'exitFullscreen', exitFullscreen)
define(document.documentElement, 'requestFullscreen', requestFullscreen)
// The app boots into a document that is ALREADY fullscreen (a reload mid-demo).
setFullscreenElement(fullscreenEl)
const addEventListenerSpy = vi.spyOn(document, 'addEventListener')

function fullscreenListenerCount() {
  return addEventListenerSpy.mock.calls.filter(([type]) => type === 'fullscreenchange').length
}

beforeAll(async () => {
  await mountSuspended({ template: '<div />' })
})

beforeEach(() => {
  requestFullscreen.mockClear()
  requestFullscreen.mockResolvedValue(undefined)
  exitFullscreen.mockClear()
  exitFullscreen.mockResolvedValue(undefined)
})

describe('useFullscreen wiring', () => {
  it('adopts the document\'s fullscreen state on first use', () => {
    // Nothing has toggled anything: this value can only have come from the initial
    // sync() against a document that was already fullscreen.
    expect(useFullscreen().active.value).toBe(true)
  })

  it('wires exactly one fullscreenchange listener however many components ask', () => {
    // HeaderBar, DashboardCanvas, WorkspaceRail and the deep-link engine all call
    // this; one listener per caller would pile up for the life of the app.
    useFullscreen()
    useFullscreen()

    expect(fullscreenListenerCount()).toBe(1)
  })

  it('hands every caller one shared flag', () => {
    const header = useFullscreen()
    const canvas = useFullscreen()

    setFullscreenElement(null)
    header.sync()
    expect(canvas.active.value).toBe(false)

    setFullscreenElement(fullscreenEl)
    canvas.sync()
    expect(header.active.value).toBe(true)
  })
})

describe('staying in sync with the browser', () => {
  it('follows fullscreenchange, including an exit the app never asked for (Esc)', async () => {
    const { active } = useFullscreen()
    setFullscreenElement(fullscreenEl)
    document.dispatchEvent(new Event('fullscreenchange'))
    await nextTick()
    expect(active.value).toBe(true)

    // Esc: the browser leaves fullscreen without routing through toggle().
    setFullscreenElement(null)
    document.dispatchEvent(new Event('fullscreenchange'))
    await nextTick()
    expect(active.value).toBe(false)
  })

  it('sync() re-reads the document on demand', () => {
    const { active, sync } = useFullscreen()

    setFullscreenElement(fullscreenEl)
    sync()
    expect(active.value).toBe(true)

    setFullscreenElement(null)
    sync()
    expect(active.value).toBe(false)
  })
})

describe('toggle', () => {
  it('enters fullscreen from a windowed document', async () => {
    setFullscreenElement(null)

    await useFullscreen().toggle()

    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    expect(exitFullscreen).not.toHaveBeenCalled()
  })

  it('leaves fullscreen from a fullscreen document', async () => {
    setFullscreenElement(fullscreenEl)

    await useFullscreen().toggle()

    expect(exitFullscreen).toHaveBeenCalledTimes(1)
    expect(requestFullscreen).not.toHaveBeenCalled()
  })

  it('swallows a refused request instead of throwing at the menu item', async () => {
    // requestFullscreen rejects whenever the gesture isn't trusted, or the app is
    // framed without allow="fullscreen". The context-menu handler does not await a
    // result, so an escaping rejection would be an unhandled promise rejection.
    setFullscreenElement(null)
    requestFullscreen.mockRejectedValueOnce(new Error('permission denied'))

    await expect(useFullscreen().toggle()).resolves.toBeUndefined()
  })

  it('swallows a refused exit too', async () => {
    setFullscreenElement(fullscreenEl)
    exitFullscreen.mockRejectedValueOnce(new Error('not allowed'))

    await expect(useFullscreen().toggle()).resolves.toBeUndefined()
  })
})
